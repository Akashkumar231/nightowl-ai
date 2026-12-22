import { join } from "node:path";
import { tool } from "@future-agi/omega-core";
import { digestOf, parsePicks, pickCandidates, validatePicks } from "./safe.mjs";
import { fetchOpenIssues, fetchQualityGate } from "./sonar.mjs";
import { handOff } from "./tirion.mjs";
import { readJson, writeJsonAtomic } from "./files.mjs";
import { acceptedFile, candidateFile, recordScan } from "./proposals.mjs";
import { ProposalError, createRemediationTool } from "./omega-remediation-worker.mjs";
import { proposeIssue } from "./remediation-pipeline.mjs";

/**
 * The tools the night workflow calls as tool steps, plus the remediation tool they share. The agents are
 * offered none of them: the workflow decides when each runs, and only deterministic code touches
 * SonarQube and the target repository.
 *
 * `handoff_to_tirion` is the planner: it runs the remediation tool once per pick. The remediation tool
 * asks Tirion, in an isolated worktree of the target repository, for the change and saves it as a
 * candidate. Nothing is applied, pushed or recorded as handed off here; that happens only after a human
 * approves the proposal in GitHub.
 */
export function createTools({ config, ledger, fetchImpl = fetch, now = () => new Date(), propose = proposeIssue }) {
  const fetchIssues = tool({
    name: "fetch_issues",
    description: "Read open SonarQube issues and keep the ones that are safe to hand to Tirion.",
    inputSchema: { epoch: "string" },
    execute: async ({ epoch }) => {
      const issues = await fetchOpenIssues(config.sonar, fetchImpl);
      const recent = await ledger.recentKeys(config.limits.resubmitAfterDays, now());
      const candidates = pickCandidates(issues, config.limits, recent);
      recordScan(config, epoch, { totalOpen: issues.length, candidateCount: candidates.length });
      return {
        epoch,
        totalOpen: issues.length,
        candidateCount: candidates.length,
        digest: digestOf(candidates),
        candidatesJson: JSON.stringify(candidates)
      };
    }
  });

  const qualityGate = tool({
    name: "quality_gate",
    description: "Read the SonarQube quality gate status of the project.",
    inputSchema: { epoch: "string" },
    execute: async ({ epoch }) => {
      const gate = await fetchQualityGate(config.sonar, fetchImpl);
      recordScan(config, epoch, { gateStatus: gate.status });
      return { epoch, ...gate };
    }
  });

  // The remediation tool: registered in the Omega runtime and the only place a proposal is created.
  const remediation = tool(
    createRemediationTool({
      checkpointDir: join(config.stateDir, "omega-tasks"),
      exec: undefined,
      proposer: {
        generate: async ({ issue, task }) => {
          const result = await propose(config, { issue, reason: task.reason, epoch: task.epoch, gateStatus: task.gateStatus });
          if (result.status !== "proposed") throw new ProposalError(result.code ?? "PROPOSAL_FAILED", result.error ?? "no proposal");
          const candidate = readJson(candidateFile(config, task.epoch, issue.key));
          return { files: candidate?.files, explanation: candidate?.reason ?? "" };
        }
      }
    })
  );

  const handoffToTirion = tool({
    name: "handoff_to_tirion",
    description:
      "Plan the picked issues: for each safe pick, have Tirion draft a validated change in an isolated worktree of the target repository and save it as a proposal for human approval.",
    inputSchema: { epoch: "string", picks: "string", candidatesJson: "string", gateStatus: "string" },
    execute: async ({ epoch, picks, candidatesJson, gateStatus }) => {
      const candidates = JSON.parse(candidatesJson);
      const { accepted, rejected } = validatePicks(parsePicks(picks), candidates, config.limits.maxHandoffs);

      if (config.stateDir && accepted.length > 0) {
        writeJsonAtomic(acceptedFile(config, epoch), {
          epoch,
          gateStatus,
          accepted: accepted.map(({ issue, reason }) => ({ issue, reason }))
        });
      }

      // The brief for each pick is written for humans to read; it is not a handoff and is never recorded as one.
      await handOff(accepted, { epoch, gateStatus }, { handoffDir: config.handoffDir, command: undefined, args: [] });

      const proposed = [];
      const noChanges = [];
      const failed = [];
      for (const { issue, reason } of accepted) {
        const result = await remediation.execute({ issue, sourceCode: "", sessionId: epoch, epoch, reason, gateStatus });
        if (result.status === "approval_pending" || result.status === "awaiting_approval") proposed.push(issue.key);
        else if (String(result.error ?? "").startsWith("NO_CHANGES")) noChanges.push(issue.key);
        else failed.push(issue.key);
      }
      const list = (keys) => keys.join(", ") || "none";
      return {
        epoch,
        proposed,
        handedOff: [],
        declined: [],
        noChanges,
        alreadyHandedOff: [],
        failed,
        rejectedPicks: rejected,
        summary:
          `proposals for approval: ${list(proposed)}; no usable change: ${list(noChanges)}; ` +
          `blocked or failed: ${list(failed)}; refused by safety: ${list(rejected)}. Nothing was applied.`
      };
    }
  });

  return [fetchIssues, qualityGate, handoffToTirion, remediation];
}
