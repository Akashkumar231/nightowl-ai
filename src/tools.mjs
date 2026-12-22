import { tool } from "@future-agi/omega-core";
import { digestOf, parsePicks, pickCandidates, validatePicks } from "./safe.mjs";
import { fetchOpenIssues, fetchQualityGate } from "./sonar.mjs";
import { handOff } from "./tirion.mjs";
import { remediateIssuesSerial } from "./integrations/tirion-worker.mjs";
import { writeJsonAtomic } from "./files.mjs";
import { acceptedFile, recordScan } from "./proposals.mjs";

/**
 * The three tools the night workflow calls as tool steps. The agents are offered none of them: the
 * workflow decides when each runs, and only deterministic code touches SonarQube and the handoff.
 */
export function createTools({ config, ledger, fetchImpl = fetch, now = () => new Date() }) {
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

  const handoffToTirion = tool({
    name: "handoff_to_tirion",
    description: "Hand the picked issues to Tirion with GitHub PR support, once each, skipping any pick that is not a safe candidate.",
    inputSchema: { epoch: "string", picks: "string", candidatesJson: "string", gateStatus: "string" },
    execute: async ({ epoch, picks, candidatesJson, gateStatus }) => {
      const candidates = JSON.parse(candidatesJson);
      const { accepted, rejected } = validatePicks(parsePicks(picks), candidates, config.limits.maxHandoffs);
      
      // Record the accepted picks first: they become the session's proposals for human approval.
      if (config.stateDir && accepted.length > 0) {
        writeJsonAtomic(acceptedFile(config, epoch), {
          epoch,
          gateStatus,
          accepted: accepted.map(({ issue, reason }) => ({ issue, reason }))
        });
      }

      // Try new integrated Tirion+GitHub workflow if configured
      let results = [];
      if (config.github?.repo) {
        try {
          results = await remediateIssuesSerial(
            accepted.map(a => a.issue),
            { epoch, gateStatus },
            { github: config.github, tirion: config.tirion }
          );
        } catch (error) {
          // Fallback to basic handoff if integrated workflow fails
          console.warn("Integrated Tirion+GitHub workflow failed:", error.message);
          results = await handOff(
            accepted,
            { epoch, gateStatus },
            { handoffDir: config.handoffDir, command: config.tirion.command, args: config.tirion.args }
          );
        }
      } else {
        // Use basic handoff if GitHub not configured
        results = await handOff(
          accepted,
          { epoch, gateStatus },
          { handoffDir: config.handoffDir, command: config.tirion.command, args: config.tirion.args }
        );
      }
      
      for (const result of results) {
        if (result.status === "handed_off" || result.status === "success") await ledger.record(result.key, epoch);
      }
      const keysWith = (status) => results.filter((result) => result.status === status).map((result) => result.key);
      const handedOff = keysWith("handed_off").concat(keysWith("success"));
      const declined = keysWith("tirion_declined");
      const noChanges = keysWith("no_changes");
      const alreadyHandedOff = keysWith("already_handed_off");
      const failed = keysWith("failed");
      return {
        epoch,
        handedOff,
        declined,
        noChanges,
        alreadyHandedOff,
        failed,
        rejectedPicks: rejected,
        summary:
          `handed to Tirion: ${handedOff.join(", ") || "none"}; declined: ${declined.join(", ") || "none"}; ` +
          `no changes: ${noChanges.join(", ") || "none"}; already handed: ${alreadyHandedOff.join(", ") || "none"}; ` +
          `failed: ${failed.join(", ") || "none"}; refused by safety: ${rejected.join(", ") || "none"}`
      };
    }
  });

  return [fetchIssues, qualityGate, handoffToTirion];
}
