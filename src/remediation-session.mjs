import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./files.mjs";
import { handOff } from "./tirion.mjs";
import { remediateIssuesSerial } from "./integrations/tirion-worker.mjs";
import { recordGitHubApprovalDecision, validateGitHubContext } from "./integrations/github-approval-bridge.mjs";
import { OUTCOMES, proposalDir, recordSessionState, sessionDirFor, validateProposalDir } from "./proposals.mjs";

const SUCCESS = new Set([OUTCOMES.EXECUTED, OUTCOMES.ALREADY_COMPLETED]);

/**
 * Executes the proposals of one approved session. It never starts unless the proposal files were
 * downloaded and validated and the GitHub approval context is complete, and every path ends in one
 * outcome that is written to state/epochs/<sessionId>/ together with the morning report.
 *
 * `handOffImpl` and `remediateImpl` are injectable so tests need no Tirion or GitHub.
 */
export async function executeSession(
  config,
  sessionId,
  { githubContext, dir = proposalDir(config), now = () => new Date(), handOffImpl = handOff, remediateImpl = remediateIssuesSerial } = {}
) {
  const startedAt = now().toISOString();
  // Facts carried by the downloaded proposals (the analysis job's state is not available here).
  let known = {};

  const finish = (outcome, message, { execution, approvals = [], results = [] } = {}) => {
    const ok = SUCCESS.has(outcome);
    if (sessionId) {
      const keysWith = (...statuses) => results.filter((r) => statuses.includes(r.status)).map((r) => r.key);
      const report = {
        handedOff: keysWith("handed_off", "success"),
        declined: keysWith("tirion_declined"),
        noChanges: keysWith("no_changes"),
        alreadyHandedOff: keysWith("already_handed_off"),
        failed: keysWith("failed"),
        summary: `${outcome}: ${message}`
      };
      writeJsonAtomic(join(sessionDirFor(config, sessionId), "execution.json"), {
        sessionId,
        outcome,
        message,
        approvals,
        results,
        report,
        ...execution
      });
      recordSessionState(config, sessionId, {
        status: ok ? "finished" : "failed",
        outcome,
        startedAt,
        finishedAt: now().toISOString(),
        error: ok ? null : message,
        ...known
      });
    }
    return { sessionId, outcome, ok, message, results };
  };

  if (!sessionId) return { sessionId, outcome: OUTCOMES.SESSION_ID_MISSING, ok: false, message: "Approved session ID is missing." };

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

  if (!validateGitHubContext(githubContext)) {
    return finish(OUTCOMES.APPROVAL_NOT_GRANTED, "Human approval was not granted: the GitHub approval context (actor, run id, environment) is incomplete.");
  }
  const approvals = check.proposals.map((proposal) => recordGitHubApprovalDecision(proposal, "approved", githubContext));

  // Without a Tirion command nothing can change code. Failing here keeps a no-op run from looking green.
  if (!config.tirion?.command) {
    return finish(
      OUTCOMES.CONFIG_MISSING,
      "CONFIG_MISSING: TIRION_COMMAND is not configured. Set the TIRION_COMMAND variable or secret (and TIRION_ARGS if needed); no remediation was run.",
      { approvals }
    );
  }

  const picks = check.proposals.map(({ issue, reason }) => ({ issue, reason }));
  const context = { epoch: sessionId, gateStatus: check.proposals[0].gateStatus ?? "NONE" };
  let results;
  try {
    results = config.github?.repo
      ? await remediateImpl(picks.map((pick) => pick.issue), context, { github: config.github, tirion: config.tirion })
      : await handOffImpl(picks, context, { handoffDir: config.handoffDir, command: config.tirion?.command, args: config.tirion?.args ?? ["{brief}"] });
  } catch (error) {
    return finish(OUTCOMES.EXECUTION_FAILED, `Remediation execution failed: ${error.message}`, { approvals });
  }

  const failed = results.filter((result) => result.status === "failed");
  if (failed.length > 0) {
    const detail = failed.map((result) => `${result.key}: ${result.error ?? "failed"}`).join("; ");
    return finish(OUTCOMES.EXECUTION_FAILED, `Remediation execution failed for ${failed.length} of ${results.length} proposals (${detail}).`, { approvals, results });
  }
  return finish(OUTCOMES.EXECUTED, `Executed ${results.length} approved proposals for session ${sessionId}.`, { approvals, results });
}
