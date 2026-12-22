import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, safeName, writeJsonAtomic } from "./files.mjs";
import { briefFor } from "./tirion.mjs";
import { generateMorningReport, writeMorningReports } from "./morning-report.mjs";

/**
 * Proposals are the briefs the night crew picked for Tirion. Analysis writes one file per pick to
 * state/proposals/<sessionId>-<taskId>.json (the naming the approval bridge already expects), the
 * workflow uploads that folder as an artifact, and the approved execution stage validates and
 * consumes it. This module also records the per-session state and morning report that
 * `cli.mjs report --session <id>` reads from state/epochs/<sessionId>/.
 */

/** Every stage of the flow ends in exactly one of these, so reports can tell the cases apart. */
export const OUTCOMES = Object.freeze({
  PROPOSALS_READY: "PROPOSALS_READY",
  NO_PROPOSALS: "NO_PROPOSALS",
  ANALYSIS_FAILED: "ANALYSIS_FAILED",
  SESSION_ID_MISSING: "SESSION_ID_MISSING",
  ARTIFACT_MISSING: "ARTIFACT_MISSING",
  PROPOSALS_INVALID: "PROPOSALS_INVALID",
  APPROVAL_NOT_GRANTED: "APPROVAL_NOT_GRANTED",
  EXECUTED: "EXECUTED",
  EXECUTION_FAILED: "EXECUTION_FAILED",
  ALREADY_COMPLETED: "ALREADY_COMPLETED",
  CONFIG_MISSING: "CONFIG_MISSING"
});

export const proposalDir = (config) => join(config.stateDir, "proposals");
export const sessionDirFor = (config, sessionId) => join(config.stateDir, "epochs", safeName(sessionId));
export const acceptedFile = (config, epoch) => join(config.stateDir, "epochs", safeName(epoch), "accepted.json");
export const scanFile = (config, epoch) => join(config.stateDir, "epochs", safeName(epoch), "scan.json");
export const fingerprintOf = (text) => createHash("sha256").update(text).digest("hex");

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

/** Writes one proposal file per accepted pick of the given nights. Returns the file paths. */
export function writeProposals(config, sessionId, epochs, now = () => new Date()) {
  const dir = proposalDir(config);
  const files = new Set();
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
        // Carried inside the artifact so the execute job, which never sees analysis state, can report them.
        scan: scan ? { totalOpen: scan.totalOpen ?? 0, candidateCount: scan.candidateCount ?? 0 } : undefined,
        brief,
        createdAt: now().toISOString(),
        proposedDiff: { kind: "brief", diffFingerprint: fingerprintOf(brief) }
      });
      files.add(file);
    }
  }
  return [...files];
}

/**
 * Checks that the proposal folder holds real, intact proposals for this session.
 * Returns { ok: true, files, proposals } or { ok: false, code, message }.
 */
export function validateProposalDir(dir, sessionId) {
  if (!sessionId) {
    return { ok: false, code: "SESSION_ID_MISSING", message: "Approved session ID is missing." };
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
      if (proposal.sessionId !== sessionId) problems.push(`${name}: belongs to session ${proposal.sessionId}`);
      else if (!proposal.issue?.key || typeof proposal.brief !== "string") problems.push(`${name}: missing issue or brief`);
      else if (proposal.proposedDiff?.diffFingerprint !== fingerprintOf(proposal.brief)) problems.push(`${name}: fingerprint mismatch`);
      else proposals.push(proposal);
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
 * Called when an autonomous session ends: turns the nights' accepted picks into proposal files,
 * records the session state and picks the single outcome of the analysis stage.
 */
export function finalizeAnalysis(config, { sessionId, state, now = () => new Date() }) {
  const succeeded = state.successfulNights.map((night) => night.epoch);
  let outcome;
  let files = [];
  if (succeeded.length === 0 && state.failedNights.length > 0) {
    outcome = OUTCOMES.ANALYSIS_FAILED;
  } else {
    files = writeProposals(config, sessionId, succeeded, now);
    outcome = files.length > 0 ? OUTCOMES.PROPOSALS_READY : OUTCOMES.NO_PROPOSALS;
  }
  const failed = outcome === OUTCOMES.ANALYSIS_FAILED;
  const lastScan = succeeded.length > 0 ? readScan(config, succeeded[succeeded.length - 1]) : undefined;
  const { reportError } = recordSessionState(config, sessionId, {
    scan: lastScan
      ? { totalOpen: lastScan.totalOpen ?? 0, candidateCount: lastScan.candidateCount ?? 0, gateStatus: lastScan.gateStatus ?? "NONE" }
      : undefined,
    status: failed ? "failed" : "analyzed",
    outcome,
    proposalCount: files.length,
    startedAt: state.startedAt,
    finishedAt: now().toISOString(),
    attempts: 1,
    error: failed ? state.failedNights.map((night) => night.error ?? night.status).join("; ") : null
  });
  return { outcome, proposalCount: files.length, proposalDir: proposalDir(config), reportError };
}
