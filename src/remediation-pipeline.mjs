import { join } from "node:path";
import { openLedger } from "./ledger.mjs";
import { setupWorktree, cleanupWorktree } from "./integrations/git-worktree.mjs";
import { createPullRequest, findPullRequest, parseGitHubRepo } from "./integrations/github.mjs";
import { pushBranch, stageAndCommit } from "./integrations/git-ops.mjs";
import {
  assertIsolatedWorktree,
  assertTargetAllowed,
  generateChangesWithTirion,
  TirionError
} from "./integrations/tirion-worker.mjs";
import {
  RemediationTaskExecutor,
  loadTaskCheckpoint,
  securityCheckChanges,
  validateProposedFiles
} from "./omega-remediation-worker.mjs";
import { sessionDirFor, writeCandidate } from "./proposals.mjs";
import { captureBaseline } from "./services/baseline-capture.mjs";
import { createSonarRescanService } from "./services/sonar-rescan.mjs";

/**
 * The two halves of the remediation lifecycle.
 *
 *  proposeIssue    (analysis job)  isolated target worktree -> Tirion writes changes -> the changes are
 *                                  captured, validated and saved as a candidate. Nothing is applied to
 *                                  the target repository and nothing is pushed.
 *  deliverProposal (execute job)   after verified GitHub approval: apply only the approved changes in a
 *                                  fresh worktree -> inspect the real diff -> tests, security checks and
 *                                  an independent SonarCloud rescan -> commit, push, pull request.
 *
 * Every external step goes through `deps`, so tests run the real control flow without Tirion, git
 * remotes, GitHub or SonarCloud.
 */

const defaults = {
  setupWorktree,
  cleanupWorktree,
  generateChanges: generateChangesWithTirion,
  captureBaseline,
  assertIsolated: assertIsolatedWorktree,
  stageAndCommit,
  pushBranch,
  createPullRequest,
  findPullRequest
};

async function cleanup(deps, worktree) {
  if (!worktree) return;
  try {
    await deps.cleanupWorktree(worktree.worktreePath, worktree.mainCheckout);
  } catch {
    // A leftover worktree is harmless; it never changes the outcome.
  }
}

/** Plans one issue. Returns { key, status: "proposed" | "no_changes" | "failed", code?, error? }. */
export async function proposeIssue(config, { issue, reason, epoch, gateStatus }, overrides = {}) {
  const deps = { ...defaults, ...overrides };
  let worktree;
  const fail = (error, status = "failed") => {
    const code = error.code ?? "ERROR";
    writeCandidate(config, epoch, {
      issue,
      reason,
      files: [],
      blockedReason: `${code}: ${String(error.message).replace(/^[A-Z_]+: /, "")}`
    });
    return { key: issue.key, status, code, error: error.message };
  };
  try {
    assertTargetAllowed({ targetRepo: config.target?.repo, selfRepo: config.selfRepo });
    if (!config.tirion?.command) throw new TirionError("CONFIG_MISSING", "TIRION_COMMAND is not configured");
    worktree = await deps.setupWorktree({ github: { repo: config.target.repo } }, issue, epoch);
    const baseline = await deps.captureBaseline(config, issue.key);
    const generated = await deps.generateChanges(
      {
        issue,
        context: { epoch, gateStatus, reason },
        worktreePath: worktree.worktreePath,
        tirion: config.tirion,
        appRoot: config.appRoot,
        targetRepo: config.target.repo,
        selfRepo: config.selfRepo
      },
      deps.tirionDeps ?? {}
    );
    if (generated.files.length === 0) {
      const detail = generated.rejected?.length ? ` (rejected: ${generated.rejected.map((r) => `${r.file} ${r.reason}`).join(", ")})` : "";
      const error = Object.assign(new Error(`NO_CHANGES: Tirion produced no usable file changes${detail}`), { code: "NO_CHANGES" });
      return fail(error, "no_changes");
    }
    const checked = validateProposedFiles(generated.files);
    if (!checked.ok) return fail(Object.assign(new Error(checked.errors.join("; ")), { code: checked.errors[0].split(":")[0] }));
    const security = securityCheckChanges(checked.files);
    if (!security.ok) return fail(Object.assign(new Error(security.violations.join("; ")), { code: "SECURITY_CHECK" }));
    writeCandidate(config, epoch, {
      issue,
      reason,
      files: checked.files,
      baseline: baseline.baseline ?? null,
      baselineError: baseline.error ?? null,
      targetRepo: config.target.repo,
      branchName: worktree.branchName
    });
    return { key: issue.key, status: "proposed", files: checked.files.length };
  } catch (error) {
    return fail(error);
  } finally {
    await cleanup(deps, worktree);
  }
}

const redoable = new Set(["EXECUTING", "VERIFYING", "FAILED", "UNVERIFIED", "VERIFIED"]);

/**
 * Applies and delivers one approved proposal. `evidence` is verified GitHub approval evidence bound to
 * this proposal's fingerprint. Safe to run again after any interruption: a pushed branch is not pushed
 * again and an existing pull request is reused.
 */
export async function deliverProposal(config, { proposal, sessionId, evidence }, overrides = {}) {
  const deps = { ...defaults, ...overrides };
  const key = proposal.issue.key;
  const taskDir = join(sessionDirFor(config, sessionId), "tasks");
  const executor = new RemediationTaskExecutor({
    checkpointDir: taskDir,
    sonarService: deps.sonarService ?? createSonarRescanService(config),
    exec: deps.exec,
    testTimeoutMs: config.verification?.testTimeoutMs,
    environment: config.approval?.environment
  });
  const taskId = `remediate-${proposal.taskId}-${sessionId}`;
  let worktree;
  try {
    let task = loadTaskCheckpoint(taskDir, taskId);
    if (task?.steps?.delivered?.pr) return { key, status: "already_delivered", pr: task.steps.delivered.pr };
    if (!task) {
      task = await executor.createTask(proposal.issue, "", { sessionId, epoch: proposal.epoch, taskId });
      task = executor.adoptProposal(task, proposal);
      if (task.status === "PROPOSAL_INVALID") return { key, status: "failed", error: task.error };
      task = await executor.requestApprovalStep(task);
    }
    if (task.status === "REJECTED") return { key, status: "rejected" };
    if (task.status === "APPROVAL_PENDING") task = executor.recordApproval(task, "approve", evidence.reviewer, evidence);

    const targetRepo = proposal.targetRepo ?? config.target?.repo;
    assertTargetAllowed({ targetRepo, selfRepo: config.selfRepo });
    const delivered = task.steps.delivered;
    const branchName = delivered?.branch ?? proposal.branchName ?? `fix/sonarqube-${proposal.taskId}`;

    if (!delivered?.pushedAt) {
      if (redoable.has(task.status)) {
        // Interrupted before anything left the runner: start the local work again from the approval.
        task.status = "APPROVED";
        task.steps.executed = null;
        task.steps.verified = null;
        task.attempts = (task.attempts ?? 0) + 1;
        executor.save(task);
      }
      worktree = await deps.setupWorktree({ github: { repo: targetRepo } }, proposal.issue, `${sessionId}-exec`);
      await deps.assertIsolated(
        { worktreePath: worktree.worktreePath, appRoot: config.appRoot, targetRepo, selfRepo: config.selfRepo },
        deps.gitDeps ?? {}
      );
      task = await executor.executeChanges(task, worktree.worktreePath);
      if (task.status === "FAILED") return { key, status: "failed", error: task.steps.executed?.error ?? "execution failed" };
      task = await executor.verifyFix(task, worktree.worktreePath, proposal.issue, { baseline: proposal.baseline });
      if (task.status !== "VERIFIED") {
        return { key, status: "unverified", verification: summarizeVerification(task.steps.verified) };
      }
      const files = task.steps.proposed.files.map((change) => change.file);
      const commit = await deps.stageAndCommit(
        worktree.worktreePath,
        files,
        `fix(sonarqube): ${proposal.issue.rule} (${key})\n\nApproved by ${evidence.reviewer} in workflow run ${evidence.runId}.`,
        deps.gitDeps ?? {}
      );
      await deps.pushBranch(worktree.worktreePath, branchName, { ...(deps.gitDeps ?? {}), secrets: [config.env?.GH_TOKEN] });
      task.steps.delivered = { branch: branchName, commit, pushedAt: new Date().toISOString(), pr: null };
      executor.save(task);
    }

    const repoInfo = parseGitHubRepo(targetRepo);
    let pr = await deps.findPullRequest(repoInfo, branchName, deps.ghDeps ?? {});
    if (!pr) {
      pr = await deps.createPullRequest(
        repoInfo,
        branchName,
        `Fix SonarQube ${key}: ${proposal.issue.rule}`,
        `${proposal.brief}\n\n---\nVerified: tests passed, SonarCloud rescan resolved the issue.\nApproved by ${evidence.reviewer} (workflow run ${evidence.runId}).`,
        "main",
        true,
        deps.ghDeps ?? {}
      );
    }
    task.steps.delivered = { ...task.steps.delivered, pr: { url: pr.url, number: pr.number, state: pr.state } };
    executor.save(task);
    await openLedger(config.stateDir).record(key, sessionId);
    return {
      key,
      status: "success",
      pr: task.steps.delivered.pr,
      changes: { files: task.steps.proposed.files.map((change) => change.file) },
      verification: summarizeVerification(task.steps.verified)
    };
  } catch (error) {
    return { key, status: "failed", error: error.message };
  } finally {
    await cleanup(deps, worktree);
  }
}

function summarizeVerification(verified) {
  if (!verified) return null;
  return {
    security: verified.security?.ok ? "passed" : verified.security?.violations,
    tests: verified.tests?.status,
    rescan: verified.issueFixed?.status,
    detail: verified.issueFixed?.reason ?? verified.issueFixed?.error ?? verified.issueFixed?.comparison?.issues ?? null
  };
}
