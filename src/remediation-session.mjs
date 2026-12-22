import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./files.mjs";
import { bindApprovalEvidence, verifyGitHubApproval } from "./integrations/github-approval-bridge.mjs";
import { assertTargetAllowed } from "./integrations/tirion-worker.mjs";
import {
  OUTCOMES,
  isValidSessionId,
  proposalDir,
  recordSessionState,
  sessionDirFor,
  validateProposalDir
} from "./proposals.mjs";
import { deliverProposal } from "./remediation-pipeline.mjs";

const SUCCESS = new Set([OUTCOMES.EXECUTED, OUTCOMES.ALREADY_COMPLETED]);
const DELIVERED = new Set(["success", "already_delivered"]);

/**
 * Executes the proposals of one session after a human approved them in GitHub.
 *
 * It never applies anything unless: the session id is well formed, the proposal files were downloaded and
 * pass validation (including their fingerprints), the approval is read back from GitHub for this run and
 * environment (and, when configured, from an authorized reviewer), and a target repository other than
 * NightOwl's own is configured. Each proposal is then delivered by `deliverProposal` (apply, inspect the
 * diff, test, rescan, commit, push, pull request). A proposal counts as fixed only after verification.
 * Every path ends in one outcome written to state/epochs/<sessionId>/ with the morning report.
 *
 * `deliver` and `verifyApproval` are injectable so tests run the real control flow without GitHub.
 */
export async function executeSession(
  config,
  sessionId,
  {
    githubContext,
    dir = proposalDir(config),
    now = () => new Date(),
    deliver = deliverProposal,
    verifyApproval = verifyGitHubApproval,
    fetchImpl,
    deliverDeps
  } = {}
) {
  const startedAt = now().toISOString();
  let known = {};

  const finish = (outcome, message, { approvals = [], results = [] } = {}) => {
    const ok = SUCCESS.has(outcome);
    const keysWith = (...statuses) => results.filter((r) => statuses.includes(r.status)).map((r) => r.key);
    const report = {
      handedOff: keysWith("success", "already_delivered"),
      fixed: keysWith("success", "already_delivered"),
      declined: [],
      noChanges: [],
      alreadyHandedOff: keysWith("already_delivered"),
      unverified: keysWith("unverified"),
      failed: keysWith("failed", "rejected"),
      summary: `${outcome}: ${message}`
    };
    writeJsonAtomic(join(sessionDirFor(config, sessionId), "execution.json"), {
      sessionId,
      outcome,
      message,
      approvals,
      results,
      report
    });
    recordSessionState(config, sessionId, {
      status: ok ? "finished" : "failed",
      outcome,
      startedAt,
      finishedAt: now().toISOString(),
      error: ok ? null : message,
      ...known
    });
    return { sessionId, outcome, ok, message, results };
  };

  if (!sessionId) return { sessionId, outcome: OUTCOMES.SESSION_ID_MISSING, ok: false, message: "Approved session ID is missing." };
  if (!isValidSessionId(sessionId)) {
    return { sessionId, outcome: OUTCOMES.SESSION_ID_INVALID, ok: false, message: `Session ID ${JSON.stringify(sessionId)} is not a valid NightOwl session id.` };
  }

  const previous = readJson(join(sessionDirFor(config, sessionId), "meta.json"));
  if (previous?.status === "finished" && previous.outcome === OUTCOMES.EXECUTED) {
    return { sessionId, outcome: OUTCOMES.ALREADY_COMPLETED, ok: true, message: `Session ${sessionId} was already executed; nothing to do.`, results: [] };
  }

  const check = validateProposalDir(dir, sessionId);
  if (!check.ok) {
    const outcome = check.code === "PROPOSAL_INVALID" ? OUTCOMES.PROPOSALS_INVALID : OUTCOMES.ARTIFACT_MISSING;
    return finish(outcome, check.message);
  }
  known = { proposalCount: check.proposals.length };
  const scan = check.proposals.find((proposal) => proposal.scan)?.scan;
  if (scan) known.scan = { ...scan, gateStatus: check.proposals[0].gateStatus ?? "NONE" };

  // The decision is read back from GitHub for this run; nothing the process was told can stand in for it.
  const env = config.env ?? {};
  const approval = await verifyApproval({
    githubContext,
    repository: env.GITHUB_REPOSITORY,
    token: env.APPROVALS_API_TOKEN ?? env.GITHUB_TOKEN,
    authorizedReviewers: config.approval?.authorizedReviewers ?? [],
    fetchImpl
  });
  if (!approval.ok) {
    const outcome =
      approval.code === "APPROVAL_REJECTED"
        ? OUTCOMES.APPROVAL_REJECTED
        : approval.code === "APPROVAL_UNVERIFIED"
          ? OUTCOMES.APPROVAL_UNVERIFIED
          : OUTCOMES.APPROVAL_NOT_GRANTED;
    return finish(outcome, `${approval.code}: ${approval.message} No remediation was applied.`);
  }

  try {
    assertTargetAllowed({ targetRepo: config.target?.repo, selfRepo: config.selfRepo });
  } catch (error) {
    return finish(OUTCOMES.CONFIG_MISSING, `${error.message}. No remediation was applied.`);
  }

  const approvals = check.proposals.map((proposal) => ({
    taskId: proposal.taskId,
    sessionId,
    proposalFingerprint: proposal.proposedDiff.diffFingerprint,
    decision: "approved",
    reviewer: approval.base.reviewer,
    reviewedAt: now().toISOString(),
    workflowRunId: approval.base.runId,
    environment: approval.base.environment,
    newStatus: "APPROVED"
  }));

  const results = [];
  for (const proposal of check.proposals) {
    const evidence = bindApprovalEvidence(approval.base, proposal.proposedDiff.diffFingerprint);
    try {
      results.push(await deliver(config, { proposal, sessionId, evidence }, deliverDeps));
    } catch (error) {
      results.push({ key: proposal.issue.key, status: "failed", error: error.message });
    }
  }

  const failed = results.filter((result) => result.status === "failed" || result.status === "rejected");
  if (failed.length > 0) {
    const detail = failed.map((result) => `${result.key}: ${result.error ?? result.status}`).join("; ");
    return finish(OUTCOMES.EXECUTION_FAILED, `Remediation failed for ${failed.length} of ${results.length} proposals (${detail}).`, { approvals, results });
  }
  const unverified = results.filter((result) => !DELIVERED.has(result.status));
  if (unverified.length > 0) {
    const detail = unverified.map((result) => `${result.key}: ${JSON.stringify(result.verification ?? {})}`).join("; ");
    return finish(OUTCOMES.EXECUTION_UNVERIFIED, `No pull request was opened for ${unverified.length} proposals because verification did not pass (${detail}).`, { approvals, results });
  }
  return finish(OUTCOMES.EXECUTED, `Fixed and verified ${results.length} proposals; pull requests are open in ${config.target.repo}.`, { approvals, results });
}
