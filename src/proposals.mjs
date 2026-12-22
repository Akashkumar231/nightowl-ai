import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, safeName, writeJsonAtomic } from "./files.mjs";
import { briefFor } from "./tirion.mjs";
import { generateMorningReport, writeMorningReports } from "./morning-report.mjs";
import { validateProposedFiles } from "./omega-remediation-worker.mjs";

/**
 * A proposal is a validated set of file changes for one issue, generated in an isolated worktree of the
 * target repository. Planning writes a candidate per issue to state/epochs/<epoch>/candidates/<KEY>.json;
 * when an analysis session ends the candidates become state/proposals/<sessionId>-<KEY>.json, the folder
 * the workflow uploads as an artifact. The approved execution stage validates and applies exactly those
 * files. This module also records the per-session state and morning report that
 * `cli.mjs report --session <id>` reads from state/epochs/<sessionId>/.
 */

/** Every stage of the flow ends in exactly one of these, so reports can tell the cases apart. */
export const OUTCOMES = Object.freeze({
  PROPOSALS_READY: "PROPOSALS_READY",
  NO_PROPOSALS: "NO_PROPOSALS",
  PROPOSAL_GENERATION_BLOCKED: "PROPOSAL_GENERATION_BLOCKED",
  ANALYSIS_FAILED: "ANALYSIS_FAILED",
  SESSION_ID_MISSING: "SESSION_ID_MISSING",
  SESSION_ID_INVALID: "SESSION_ID_INVALID",
  ARTIFACT_MISSING: "ARTIFACT_MISSING",
  PROPOSALS_INVALID: "PROPOSALS_INVALID",
  APPROVAL_NOT_GRANTED: "APPROVAL_NOT_GRANTED",
  APPROVAL_UNVERIFIED: "APPROVAL_UNVERIFIED",
  APPROVAL_REJECTED: "APPROVAL_REJECTED",
  EXECUTED: "EXECUTED",
  EXECUTION_FAILED: "EXECUTION_FAILED",
  EXECUTION_UNVERIFIED: "EXECUTION_UNVERIFIED",
  ALREADY_COMPLETED: "ALREADY_COMPLETED",
  CONFIG_MISSING: "CONFIG_MISSING"
});

const SESSION_ID_PATTERN = /^auto-\d{8}T\d{6}Z-[0-9a-f]{8}$/;
/** A session id is used in file names and artifact names, so only the generated form is accepted. */
export const isValidSessionId = (value) => typeof value === "string" && SESSION_ID_PATTERN.test(value);

export const proposalDir = (config) => join(config.stateDir, "proposals");
export const sessionDirFor = (config, sessionId) => join(config.stateDir, "epochs", safeName(sessionId));
export const acceptedFile = (config, epoch) => join(config.stateDir, "epochs", safeName(epoch), "accepted.json");
export const candidateFile = (config, epoch, key) => join(config.stateDir, "epochs", safeName(epoch), "candidates", `${safeName(key)}.json`);
export const scanFile = (config, epoch) => join(config.stateDir, "epochs", safeName(epoch), "scan.json");
export const fingerprintOf = (text) => createHash("sha256").update(text).digest("hex");
/** The fingerprint a reviewer's decision is bound to: the brief and every proposed file change. */
export const proposalFingerprint = ({ brief, files }) => fingerprintOf(JSON.stringify({ brief, files }));

/** Merges `patch` into the night's scan.json (issue counts and gate status read from SonarQube). */
export function recordScan(config, epoch, patch) {
  if (!config?.stateDir || !epoch) return;
  const file = scanFile(config, epoch);
  let existing;
  try {
    existing = readJson(file);
  } catch {
    existing = undefined;
  }
  writeJsonAtomic(file, { ...(existing ?? {}), epoch, ...patch });
}

/** The scan figures of a night, or undefined when none were recorded. */
export function readScan(config, epoch) {
  try {
    return readJson(scanFile(config, epoch));
  } catch {
    return undefined;
  }
}

/** Saves what planning produced for one issue: validated file changes and the pre-change baseline. */
export function writeCandidate(config, epoch, candidate) {
  writeJsonAtomic(candidateFile(config, epoch, candidate.issue.key), { epoch, ...candidate });
}

/**
 * Writes one proposal file per accepted pick that has a candidate with valid file changes. A pick
 * without one is reported in `blocked` and never reaches approval. Returns { files, blocked }.
 */
export function writeProposals(config, sessionId, epochs, now = () => new Date()) {
  const dir = proposalDir(config);
  const files = new Set();
  const blocked = [];
  for (const epoch of new Set(epochs)) {
    let data;
    try {
      data = readJson(acceptedFile(config, epoch));
    } catch {
      continue;
    }
    const scan = readScan(config, epoch);
    for (const { issue, reason } of data?.accepted ?? []) {
      if (!issue?.key) continue;
      let candidate;
      try {
        candidate = readJson(candidateFile(config, epoch, issue.key));
      } catch {
        candidate = undefined;
      }
      const checked = validateProposedFiles(candidate?.files);
      if (!candidate || !checked.ok) {
        blocked.push({ key: issue.key, reason: candidate?.blockedReason ?? checked.errors?.[0] ?? "NO_CANDIDATE: no proposed change was generated" });
        continue;
      }
      const taskId = safeName(issue.key);
      const brief = briefFor(issue, { epoch, gateStatus: data.gateStatus, reason });
      const file = join(dir, `${safeName(sessionId)}-${taskId}.json`);
      writeJsonAtomic(file, {
        sessionId,
        taskId,
        epoch,
        issue,
        reason,
        gateStatus: data.gateStatus ?? "NONE",
        targetRepo: candidate.targetRepo ?? config.target?.repo ?? null,
        branchName: candidate.branchName ?? `fix/sonarqube-${taskId}`,
        analysisRunId: config.env?.GITHUB_RUN_ID ?? null,
        baseline: candidate.baseline ?? null,
        // Carried inside the artifact so the execute job, which never sees analysis state, can report them.
        scan: scan ? { totalOpen: scan.totalOpen ?? 0, candidateCount: scan.candidateCount ?? 0 } : undefined,
        brief,
        files: checked.files,
        createdAt: now().toISOString(),
        proposedDiff: { kind: "files", diffFingerprint: proposalFingerprint({ brief, files: checked.files }) }
      });
      files.add(file);
    }
  }
  return { files: [...files], blocked };
}

/**
 * Checks that the proposal folder holds real, intact proposals for this session.
 * Returns { ok: true, files, proposals } or { ok: false, code, message }.
 */
export function validateProposalDir(dir, sessionId) {
  if (!sessionId) {
    return { ok: false, code: "SESSION_ID_MISSING", message: "Approved session ID is missing." };
  }
  if (!isValidSessionId(sessionId)) {
    return { ok: false, code: "SESSION_ID_INVALID", message: `Session ID ${JSON.stringify(sessionId)} is not a valid NightOwl session id.` };
  }
  if (!existsSync(dir)) {
    return { ok: false, code: "PROPOSAL_DIR_MISSING", message: `Proposal directory is missing: ${dir}` };
  }
  const prefix = `${safeName(sessionId)}-`;
  const files = readdirSync(dir).filter((name) => name.startsWith(prefix) && name.endsWith(".json")).sort();
  if (files.length === 0) {
    return {
      ok: false,
      code: "PROPOSAL_DIR_EMPTY",
      message: `Proposal directory ${dir} has no proposal files for session ${sessionId}.`
    };
  }
  const proposals = [];
  const problems = [];
  for (const name of files) {
    try {
      const proposal = JSON.parse(readFileSync(join(dir, name), "utf8"));
      const changes = validateProposedFiles(proposal.files);
      if (proposal.sessionId !== sessionId) problems.push(`${name}: belongs to session ${proposal.sessionId}`);
      else if (!proposal.issue?.key || typeof proposal.brief !== "string") problems.push(`${name}: missing issue or brief`);
      else if (!changes.ok) problems.push(`${name}: ${changes.errors[0]}`);
      else if (proposal.proposedDiff?.diffFingerprint !== proposalFingerprint({ brief: proposal.brief, files: changes.files })) problems.push(`${name}: fingerprint mismatch`);
      else proposals.push({ ...proposal, files: changes.files });
    } catch (error) {
      problems.push(`${name}: ${error.message}`);
    }
  }
  if (problems.length > 0) {
    return { ok: false, code: "PROPOSAL_INVALID", message: `Proposal files failed validation: ${problems.join("; ")}` };
  }
  return { ok: true, files, proposals };
}

/**
 * Merges `meta` into state/epochs/<sessionId>/meta.json and regenerates the morning report there.
 * Report problems are returned, never thrown, so state is still saved.
 */
export function recordSessionState(config, sessionId, meta) {
  const sessionDir = sessionDirFor(config, sessionId);
  const metaFile = join(sessionDir, "meta.json");
  writeJsonAtomic(metaFile, { ...(readJson(metaFile) ?? {}), sessionId, ...meta });
  try {
    writeMorningReports(sessionDir, generateMorningReport(sessionDir, config), config);
    return { sessionDir, reportError: null };
  } catch (error) {
    return { sessionDir, reportError: error.message };
  }
}

/**
 * Called when an autonomous session ends: turns the nights' candidates into proposal files, records the
 * session state and picks the single outcome of the analysis stage.
 */
export function finalizeAnalysis(config, { sessionId, state, now = () => new Date() }) {
  const succeeded = state.successfulNights.map((night) => night.epoch);
  let outcome;
  let written = { files: [], blocked: [] };
  let picked = 0;
  if (succeeded.length === 0 && state.failedNights.length > 0) {
    outcome = OUTCOMES.ANALYSIS_FAILED;
  } else {
    written = writeProposals(config, sessionId, succeeded, now);
    picked = written.files.length + written.blocked.length;
    if (written.files.length > 0) outcome = OUTCOMES.PROPOSALS_READY;
    else outcome = picked > 0 ? OUTCOMES.PROPOSAL_GENERATION_BLOCKED : OUTCOMES.NO_PROPOSALS;
  }
  const failed = outcome === OUTCOMES.ANALYSIS_FAILED;
  const lastScan = succeeded.length > 0 ? readScan(config, succeeded[succeeded.length - 1]) : undefined;
  const { reportError } = recordSessionState(config, sessionId, {
    scan: lastScan
      ? { totalOpen: lastScan.totalOpen ?? 0, candidateCount: lastScan.candidateCount ?? 0, gateStatus: lastScan.gateStatus ?? "NONE" }
      : undefined,
    status: failed ? "failed" : "analyzed",
    outcome,
    proposalCount: written.files.length,
    blocked: written.blocked,
    startedAt: state.startedAt,
    finishedAt: now().toISOString(),
    attempts: 1,
    error: failed
      ? state.failedNights.map((night) => night.error ?? night.status).join("; ")
      : outcome === OUTCOMES.PROPOSAL_GENERATION_BLOCKED
        ? written.blocked.map((entry) => `${entry.key}: ${entry.reason}`).join("; ")
        : null
  });
  return { outcome, proposalCount: written.files.length, blocked: written.blocked, proposalDir: proposalDir(config), reportError };
}
