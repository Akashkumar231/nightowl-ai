/**
 * Omega-based Code Remediation Worker
 *
 * Task lifecycle for one SonarQube issue, persisted after every step so a restart resumes it:
 *
 *   PLANNED -> APPROVAL_PENDING -> APPROVED -> EXECUTING -> VERIFYING -> VERIFIED
 *   alternative terminals: PROPOSAL_INVALID, REJECTED, FAILED, UNVERIFIED
 *
 * - A proposal is a validated list of file changes ({ file, originalContent, newContent }); a proposal
 *   with no usable change never reaches APPROVAL_PENDING.
 * - APPROVED and REJECTED can only be recorded from evidence of an authenticated GitHub Environment
 *   decision (see github-approval-bridge.mjs verifyGitHubApproval).
 * - Changes are applied in an isolated worktree, the real git diff is compared with the approved list,
 *   then tests, security checks and an independent SonarCloud rescan decide VERIFIED. A process exit
 *   code of the code-writing tool is never proof of a fix.
 */

import { readFileSync, writeFileSync, existsSync, renameSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { listChangedFiles, pathInside } from "./integrations/git-ops.mjs";
import { BRIEF_FILE_NAME } from "./integrations/git-ops.mjs";
import { verifyRemediation } from "./services/verification-comparator.mjs";

const execFileAsync = promisify(execFile);

const MAX_FILES = 5;
const MAX_FILE_BYTES = 512 * 1024;

/** A proposal that cannot be approved: no change, an unsafe path, an unchanged file. */
export class ProposalError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = "ProposalError";
    this.code = code;
  }
}

function extractIssueContext(issue) {
  return {
    key: issue.key,
    rule: issue.rule,
    severity: issue.severity,
    type: issue.type,
    message: issue.message,
    component: issue.component, // file path
    line: issue.line,
    effort: issue.effort
  };
}

/** A fingerprint of proposed changes for approval tracking. */
export function fingerprintDiff(proposedDiff) {
  return createHash("sha256").update(JSON.stringify(proposedDiff)).digest("hex").slice(0, 16);
}

export function loadTaskCheckpoint(checkpointDir, taskId) {
  const path = join(checkpointDir, `${taskId}.json`);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

/** Saves a task checkpoint atomically: a temp file, then a rename. */
export function saveTaskCheckpoint(checkpointDir, taskId, checkpoint) {
  const path = join(checkpointDir, `${taskId}.json`);
  const tmpPath = `${path}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(tmpPath, JSON.stringify(checkpoint, null, 2));
  try {
    renameSync(tmpPath, path);
  } catch (error) {
    if (existsSync(tmpPath)) {
      try {
        writeFileSync(tmpPath.replace(/\.tmp$/, ".bak"), JSON.stringify(checkpoint, null, 2));
      } catch {
        // Ignore backup error; the original error is thrown.
      }
    }
    throw error;
  }
}

/**
 * Checks a list of proposed file changes. Returns { ok, files, errors }.
 * A change needs a safe relative path, real new content that differs from the original, and at most
 * MAX_FILES files; a file with empty originalContent must be marked isNew.
 */
export function validateProposedFiles(files, { maxFiles = MAX_FILES } = {}) {
  const errors = [];
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, files: [], errors: ["EMPTY_PROPOSAL: the proposal contains no file changes"] };
  }
  if (files.length > maxFiles) errors.push(`TOO_MANY_FILES: ${files.length} files, at most ${maxFiles} are allowed`);
  const seen = new Set();
  const clean = [];
  for (const change of files) {
    const file = change?.file;
    try {
      if (typeof file !== "string" || /^[a-zA-Z]:/.test(file)) throw new Error(`Unsafe file path: ${JSON.stringify(file)}`);
      pathInside(process.cwd(), file);
    } catch (error) {
      errors.push(`UNSAFE_PATH: ${error.message}`);
      continue;
    }
    if (seen.has(file)) {
      errors.push(`DUPLICATE_FILE: ${file}`);
      continue;
    }
    seen.add(file);
    if (typeof change.originalContent !== "string" || typeof change.newContent !== "string") {
      errors.push(`INVALID_CONTENT: ${file} needs originalContent and newContent strings`);
      continue;
    }
    const isNew = change.isNew === true;
    if (!isNew && change.originalContent === "") {
      errors.push(`INVALID_CONTENT: ${file} has empty originalContent but is not marked isNew`);
      continue;
    }
    if (change.originalContent === change.newContent) {
      errors.push(`NO_CHANGE: ${file} is identical before and after`);
      continue;
    }
    if (Buffer.byteLength(change.newContent) > MAX_FILE_BYTES) {
      errors.push(`TOO_LARGE: ${file} exceeds ${MAX_FILE_BYTES} bytes`);
      continue;
    }
    clean.push({ file, originalContent: change.originalContent, newContent: change.newContent, isNew });
  }
  return { ok: errors.length === 0 && clean.length > 0, files: clean, errors };
}

const FORBIDDEN_PATHS = [/^\.github\//i, /^\.env(\.|$)/i, /^\.git\//i, /(^|\/)node_modules\//i, /(^|\/)\.git(ignore)?$/i];
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsq[upa]_[a-f0-9]{40}\b/
];

/**
 * Security checks on the proposed changes: no workflow, env, git or dependency-folder edits, and no
 * secret-shaped text that the original file did not already contain.
 */
export function securityCheckChanges(files) {
  const violations = [];
  for (const { file, originalContent, newContent } of files ?? []) {
    if (FORBIDDEN_PATHS.some((pattern) => pattern.test(file.replaceAll("\\", "/")))) {
      violations.push(`FORBIDDEN_PATH: ${file}`);
    }
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(newContent) && !pattern.test(originalContent)) violations.push(`SECRET_IN_CHANGE: ${file}`);
    }
  }
  return { ok: violations.length === 0, violations };
}

function buildAnalysisPrompt(context, sourceCode) {
  return `
You are analyzing a code quality issue to propose a minimal fix.

ISSUE CONTEXT:
- Key: ${context.key}
- Rule: ${context.rule}
- Severity: ${context.severity}
- Type: ${context.type}
- Effort: ${context.effort}
- Location: ${context.component}:${context.line}
- Message: ${context.message}

SOURCE CODE (${context.component}):
\`\`\`
${sourceCode}
\`\`\`

TASK:
1. Identify the exact lines causing the issue
2. Propose the minimal change to fix it
3. Ensure tests will still pass
4. Do not refactor around the issue
5. Answer with JSON only, in this shape. originalContent must be an exact, unique snippet of the file and
   newContent its replacement:
{
  "analysis": "explanation of the issue",
  "explanation": "why this fix is correct",
  "files": [{ "file": "${context.component}", "originalContent": "...", "newContent": "..." }]
}
`;
}

/** Reads the model's JSON answer into { files, explanation } or throws a ProposalError. */
function parseModelProposal(modelResponse) {
  let parsed;
  try {
    parsed = JSON.parse(modelResponse);
  } catch {
    throw new ProposalError("UNPARSEABLE_PROPOSAL", "the model response was not valid JSON");
  }
  const checked = validateProposedFiles(parsed?.files);
  if (!checked.ok) throw new ProposalError(checked.errors[0].split(":")[0], checked.errors.join("; "));
  return { files: checked.files, explanation: parsed.explanation ?? parsed.analysis ?? "" };
}

function buildProposal(issueKey, files, explanation) {
  return {
    issueKey,
    files,
    proposedDiff: files,
    explanation,
    affectedFiles: files.map((change) => change.file),
    diffFingerprint: fingerprintDiff(files),
    proposedAt: new Date().toISOString()
  };
}

/**
 * Asks the code model for a fix. `sourceCode` is the file the issue is in. Throws a ProposalError
 * when the answer holds no valid, changed file content.
 */
export async function analyzeAndProposeFix(issue, sourceCode, codeModel) {
  const context = extractIssueContext(issue);
  const analysis = await codeModel.analyze(buildAnalysisPrompt(context, sourceCode));
  const proposed = parseModelProposal(analysis);
  return buildProposal(context.key, proposed.files, proposed.explanation);
}

/**
 * Builds the approval request for a proposal: what is proposed, which files, and the fingerprint the
 * reviewer's decision will be bound to. The decision itself arrives only from GitHub (the Environment
 * review); nothing here waits for, or invents, one.
 */
export async function requestApproval(task, proposalId, { environment = "nightowl-remediation-approval" } = {}) {
  const files = task?.steps?.proposed?.files ?? [];
  return {
    proposalId,
    status: "APPROVAL_PENDING",
    requestedAt: new Date().toISOString(),
    environment,
    requiredApprovers: ["human"],
    summary: files.map((change) => ({
      file: change.file,
      isNew: change.isNew === true,
      linesBefore: change.originalContent.split("\n").length,
      linesAfter: change.newContent.split("\n").length
    }))
  };
}

/**
 * Checks that approval evidence came from an authenticated GitHub Environment decision about exactly
 * this proposal. Throws otherwise: there is no other way to reach APPROVED or REJECTED.
 */
export function assertApprovalEvidence(task, decision, evidence) {
  const wanted = decision === "approve" ? "approved" : "rejected";
  const fingerprint = task?.steps?.proposed?.diffFingerprint;
  if (
    !evidence ||
    evidence.verified !== true ||
    evidence.source !== "github-actions-approvals-api" ||
    !evidence.reviewer ||
    !evidence.runId ||
    !evidence.environment ||
    evidence.decision !== wanted ||
    !fingerprint ||
    evidence.fingerprint !== fingerprint
  ) {
    throw new Error(
      "APPROVAL_EVIDENCE_REQUIRED: a decision needs verified GitHub Environment evidence for this proposal's fingerprint"
    );
  }
}

/** Records a decision from verified evidence. Returns the record; throws without valid evidence. */
export function recordApprovalDecision(task, decision, approver, evidence) {
  assertApprovalEvidence(task, decision, evidence);
  return {
    proposalId: task.proposedDiff.diffFingerprint,
    status: decision === "approve" ? "APPROVED" : "REJECTED",
    decision,
    approver,
    evidence,
    approvedAt: new Date().toISOString()
  };
}

/**
 * Writes approved changes into a worktree. Every change is checked first (safe path, file present,
 * original content found exactly once); nothing is written unless all of them pass. It never reports
 * "applied" when no file changed.
 */
export async function applyApprovedChanges(worktreePath, issue, proposedChanges) {
  try {
    const spec = typeof proposedChanges === "string" ? JSON.parse(proposedChanges) : proposedChanges;
    const checked = validateProposedFiles(spec?.files);
    if (!checked.ok) {
      return { status: "failed", error: `NO_FILE_CHANGES: ${checked.errors.join("; ")}` };
    }
    const planned = [];
    for (const change of checked.files) {
      const filePath = pathInside(worktreePath, change.file);
      if (change.isNew) {
        if (existsSync(filePath)) throw new Error(`File already exists: ${change.file}`);
        planned.push({ filePath, content: change.newContent, file: change.file });
        continue;
      }
      if (!existsSync(filePath)) throw new Error(`File not found: ${change.file}`);
      const current = readFileSync(filePath, "utf-8");
      const occurrences = current.split(change.originalContent).length - 1;
      if (occurrences !== 1) {
        throw new Error(
          `File content mismatch in ${change.file}: expected content found ${occurrences} times (must be exactly once)`
        );
      }
      planned.push({ filePath, content: current.replace(change.originalContent, () => change.newContent), file: change.file });
    }
    for (const { filePath, content } of planned) {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, content);
    }
    return {
      status: "applied",
      appliedAt: new Date().toISOString(),
      filesModified: planned.map((entry) => entry.file)
    };
  } catch (error) {
    return { status: "failed", error: error.message };
  }
}

/** Compares the worktree's real git changes with the approved file list. */
export async function inspectAppliedDiff(worktreePath, approvedFiles, { exec = execFileAsync } = {}) {
  const changed = (await listChangedFiles(worktreePath, { exec }))
    .map((entry) => entry.file)
    .filter((file) => file !== BRIEF_FILE_NAME);
  const approved = new Set(approvedFiles);
  const unexpected = changed.filter((file) => !approved.has(file));
  const missing = approvedFiles.filter((file) => !changed.includes(file));
  return {
    ok: changed.length > 0 && unexpected.length === 0 && missing.length === 0,
    changed,
    unexpected,
    missing
  };
}

/** Runs the target repository's tests. A missing test framework is "unknown", never "passed". */
export async function runVerificationTests(worktreePath, { exec = execFileAsync, timeoutMs = 600_000 } = {}) {
  const attempt = async (tool, command, args) => {
    try {
      const { stdout } = await exec(command, args, { cwd: worktreePath, timeout: timeoutMs, encoding: "utf-8", maxBuffer: 50 * 1024 * 1024 });
      return { status: "passed", tool, exitCode: 0, output: String(stdout).slice(-2000) };
    } catch (error) {
      return { status: "failed", tool, exitCode: typeof error.code === "number" ? error.code : 1, error: String(error.message).split("\n")[0] };
    }
  };
  if (existsSync(join(worktreePath, "pom.xml"))) return attempt("mvn test", "mvn", ["-B", "-q", "test"]);
  if (existsSync(join(worktreePath, "package.json"))) return attempt("npm test", "npm", ["test"]);
  return { status: "unknown", message: "No test framework detected (maven or npm)" };
}

/**
 * Independent verification of a fix. It needs a SonarCloud rescan service
 * (`sonarService.rescan({ worktreePath, issue })` -> { issues, gateStatus }) and the baseline taken before
 * the change. Without them the answer is "unavailable", which is not a pass.
 */
export async function verifyIssueFix(worktreePath, issue, sonarService, { baseline, testsPassed } = {}) {
  if (!sonarService || typeof sonarService.rescan !== "function") {
    return { status: "unavailable", reason: "No SonarCloud rescan service is configured" };
  }
  if (!baseline) return { status: "unavailable", reason: "No baseline was captured before the change" };
  try {
    const scan = await sonarService.rescan({ worktreePath, issue });
    if (!scan || !Array.isArray(scan.issues)) {
      return { status: "failed", error: "The rescan returned no issue list" };
    }
    const severityCounts = { BLOCKER: 0, CRITICAL: 0, MAJOR: 0, MINOR: 0, INFO: 0 };
    for (const found of scan.issues) if (found.severity in severityCounts) severityCounts[found.severity] += 1;
    const comparison = verifyRemediation(
      baseline,
      {
        gateStatus: scan.gateStatus,
        testsPassed,
        buildPassed: testsPassed,
        totalIssues: scan.issues.length,
        codeSmells: scan.issues.filter((found) => found.type === "CODE_SMELL").length,
        severityCounts,
        postFixIssues: scan.issues
      },
      issue.key
    );
    return {
      status: comparison.passed ? "verified" : "failed",
      verification: {
        issueResolved: comparison.detail.issueResolved,
        newIssuesIntroduced: scan.issues.length > (baseline.totalIssues ?? 0),
        testsPassed: testsPassed === true,
        gateStatus: scan.gateStatus
      },
      comparison,
      verifiedAt: new Date().toISOString()
    };
  } catch (error) {
    return { status: error.code === "SCANNER_UNAVAILABLE" ? "unavailable" : "failed", error: error.message };
  }
}

/**
 * Task execution orchestrator: proposal, approval, application and verification, checkpointed.
 * `proposer.generate({ issue, task, sourceCode })` may supply the changes (for example from Tirion);
 * without one the code model is asked.
 */
export class RemediationTaskExecutor {
  constructor({ checkpointDir, codeModel, sonarService, proposer, exec, testTimeoutMs, environment }) {
    this.checkpointDir = checkpointDir;
    this.codeModel = codeModel;
    this.sonarService = sonarService;
    this.proposer = proposer;
    this.exec = exec ?? execFileAsync;
    this.testTimeoutMs = testTimeoutMs;
    this.environment = environment;
  }

  save(task) {
    saveTaskCheckpoint(this.checkpointDir, task.taskId, task);
    return task;
  }

  async createTask(issue, sourceCode, context) {
    const taskId = context.taskId ?? `remediate-${issue.key}-${Date.now()}`;
    return this.save({
      taskId,
      issueKey: issue.key,
      status: "PLANNED",
      sessionId: context.sessionId,
      epoch: context.epoch,
      createdAt: new Date().toISOString(),
      steps: { proposed: null, approval: null, executed: null, verified: null, delivered: null }
    });
  }

  /** Step 1: propose changes. An empty or invalid proposal ends the task as PROPOSAL_INVALID. */
  async proposeChanges(task, issue, sourceCode) {
    if (task.status !== "PLANNED") throw new Error(`Task not in PLANNED state: ${task.status}`);
    try {
      let proposal;
      if (this.proposer) {
        const generated = await this.proposer.generate({ issue, task, sourceCode });
        const checked = validateProposedFiles(generated?.files);
        if (!checked.ok) throw new ProposalError(checked.errors[0].split(":")[0], checked.errors.join("; "));
        proposal = buildProposal(issue.key, checked.files, generated.explanation ?? "");
      } else {
        proposal = await analyzeAndProposeFix(issue, sourceCode, this.codeModel);
      }
      task.status = "APPROVAL_PENDING";
      task.steps.proposed = proposal;
      task.proposedDiff = proposal;
    } catch (error) {
      if (!(error instanceof ProposalError)) throw error;
      task.status = "PROPOSAL_INVALID";
      task.error = error.message;
    }
    return this.save(task);
  }

  /**
   * Adopts a proposal that was generated, validated and approved elsewhere (a proposal file from an
   * earlier job). The task starts in APPROVAL_PENDING with the proposal's own fingerprint.
   */
  adoptProposal(task, proposal) {
    if (task.status !== "PLANNED") throw new Error(`Task not in PLANNED state: ${task.status}`);
    const checked = validateProposedFiles(proposal?.files);
    if (!checked.ok || !proposal?.proposedDiff?.diffFingerprint) {
      task.status = "PROPOSAL_INVALID";
      task.error = (checked.errors[0] ?? "INVALID_PROPOSAL: missing fingerprint");
      return this.save(task);
    }
    const adopted = {
      ...buildProposal(proposal.issue?.key ?? task.issueKey, checked.files, proposal.reason ?? ""),
      diffFingerprint: proposal.proposedDiff.diffFingerprint
    };
    task.status = "APPROVAL_PENDING";
    task.steps.proposed = adopted;
    task.proposedDiff = adopted;
    return this.save(task);
  }

  /** Step 2: build the approval request. */
  async requestApprovalStep(task) {
    if (task.status !== "APPROVAL_PENDING") throw new Error(`Task not in APPROVAL_PENDING state: ${task.status}`);
    task.steps.approval = await requestApproval(task, task.steps.proposed.diffFingerprint, { environment: this.environment });
    return this.save(task);
  }

  /** Records an authenticated GitHub decision. Without verified evidence it throws and changes nothing. */
  recordApproval(task, decision, approver = "unknown", evidence) {
    if (task.status !== "APPROVAL_PENDING") throw new Error(`Cannot approve task in state: ${task.status}`);
    if (decision !== "approve" && decision !== "reject") throw new Error(`Invalid decision: ${decision}`);
    assertApprovalEvidence(task, decision, evidence);
    task.steps.approval = { ...(task.steps.approval ?? {}), approver, evidence };
    if (decision === "reject") {
      task.status = "REJECTED";
      task.steps.approval.decision = "rejected";
      task.steps.approval.rejectedAt = new Date().toISOString();
    } else {
      task.status = "APPROVED";
      task.steps.approval.decision = "approved";
      task.steps.approval.approvedAt = new Date().toISOString();
    }
    return this.save(task);
  }

  /** Step 3: apply exactly the approved changes, then compare the real git diff with them. */
  async executeChanges(task, worktreePath) {
    if (task.status !== "APPROVED") throw new Error(`Task not approved: ${task.status}`);
    const proposed = task.steps.proposed;
    if (!proposed?.files?.length || fingerprintDiff(proposed.files) !== fingerprintDiff(task.proposedDiff.files)) {
      task.status = "FAILED";
      task.steps.executed = { status: "failed", error: "PROPOSAL_INTEGRITY: the approved proposal changed" };
      return this.save(task);
    }
    task.status = "EXECUTING";
    const execution = await applyApprovedChanges(worktreePath, task.issueKey, proposed);
    if (execution.status === "applied") {
      const diff = await inspectAppliedDiff(worktreePath, proposed.files.map((change) => change.file), { exec: this.exec });
      execution.diff = diff;
      if (!diff.ok) {
        execution.status = "failed";
        execution.error = `DIFF_MISMATCH: unexpected ${JSON.stringify(diff.unexpected)}, missing ${JSON.stringify(diff.missing)}`;
      }
    }
    task.steps.executed = execution;
    if (execution.status !== "applied") {
      task.status = "FAILED";
      return this.save(task);
    }
    task.status = "VERIFYING";
    return this.save(task);
  }

  /** Step 4: security check, tests and an independent SonarCloud rescan. */
  async verifyFix(task, worktreePath, issue, { baseline } = {}) {
    if (task.status !== "VERIFYING") throw new Error(`Task not in VERIFYING state: ${task.status}`);
    const security = securityCheckChanges(task.steps.proposed.files);
    const tests = await runVerificationTests(worktreePath, { exec: this.exec, timeoutMs: this.testTimeoutMs });
    const issueFixed = await verifyIssueFix(worktreePath, issue, this.sonarService, {
      baseline,
      testsPassed: tests.status === "passed"
    });
    task.steps.verified = { security, tests, issueFixed, verifiedAt: new Date().toISOString() };
    task.status =
      security.ok && tests.status === "passed" && issueFixed.status === "verified" ? "VERIFIED" : "UNVERIFIED";
    return this.save(task);
  }

  resumeTask(taskId) {
    const checkpoint = loadTaskCheckpoint(this.checkpointDir, taskId);
    if (!checkpoint) throw new Error(`Task checkpoint not found: ${taskId}`);
    return checkpoint;
  }
}

/**
 * The Omega tool for this worker, registered in the real runtime by runner.mjs. It proposes and
 * reports state; approval and application happen in later, separately gated stages.
 */
export function createRemediationTool({ checkpointDir, codeModel, sonarService, proposer, exec }) {
  const executor = new RemediationTaskExecutor({ checkpointDir, codeModel, sonarService, proposer, exec });

  return {
    name: "remediate_code_issue",
    description:
      "Analyze a SonarQube issue and propose a validated file change for human approval. Never applies a change.",
    inputSchema: {
      issue: "object",
      sourceCode: "string",
      sessionId: "string",
      epoch: "string",
      reason: "string",
      gateStatus: "string"
    },
    execute: async ({ issue, sourceCode, sessionId, epoch, reason, gateStatus }) => {
      try {
        const taskId = `remediate-${issue.key}-${epoch}`;
        let task = loadTaskCheckpoint(checkpointDir, taskId);
        if (!task) {
          task = await executor.createTask(issue, sourceCode, { sessionId, epoch, taskId });
          task.reason = reason;
          task.gateStatus = gateStatus;
          executor.save(task);
        }

        if (task.status === "PLANNED") {
          task = await executor.proposeChanges(task, issue, sourceCode);
          if (task.status === "PROPOSAL_INVALID") {
            return { status: "proposal_invalid", taskId: task.taskId, error: task.error };
          }
          task = await executor.requestApprovalStep(task);
          return {
            status: "approval_pending",
            taskId: task.taskId,
            proposedDiff: task.steps.proposed,
            message: "Approval required before applying changes"
          };
        }
        if (task.status === "APPROVAL_PENDING") {
          return { status: "awaiting_approval", taskId: task.taskId, message: "Waiting for the GitHub approval decision" };
        }
        if (task.status === "APPROVED") {
          return { status: "ready_to_execute", taskId: task.taskId, message: "Approved, ready to apply changes" };
        }
        return { status: task.status, taskId: task.taskId, result: task.steps };
      } catch (error) {
        return { status: "failed", error: error.message };
      }
    }
  };
}
