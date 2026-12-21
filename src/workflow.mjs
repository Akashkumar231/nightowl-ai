import { agentStep, defineWorkflow, inputStep, outputStep, toolStep } from "@future-agi/omega-core";

const RETRY = { maxAttempts: 3, backoffMs: 500 };

/** Agent 1: reads tonight's safe candidates and chooses which to hand to Tirion. */
export const triagerSpec = (modelId, maxHandoffs) => ({
  id: "debt-triager",
  name: "Tech debt triager",
  instructions:
    "You triage SonarQube issues for a nightly tech-debt crew. You are given a list of candidate issues that " +
    "were already filtered as safe. Choose the ones Tirion can fix mechanically with the least risk to behaviour, " +
    `at most ${maxHandoffs}. Prefer small, local, well-understood fixes; skip any issue whose message suggests a ` +
    "design change. Answer with JSON only, in this shape: " +
    '{"picks":[{"key":"<issue key>","reason":"<one short sentence>"}]}. Use only keys from the list.',
  model: modelId,
  tools: []
});

/** Agent 2: after the handoff, writes the morning report and flags what needs a human. */
export const reporterSpec = (modelId) => ({
  id: "debt-reporter",
  name: "Tech debt gatekeeper",
  instructions:
    "You are the gatekeeper of a nightly tech-debt crew. From the facts you are given, write a short morning " +
    "report (at most five lines): the quality gate status, which issues were handed to Tirion, anything that " +
    "failed or was refused, and one sentence on whether the gate is at risk. Use every issue key exactly. Do not " +
    "invent issues or results.",
  model: modelId,
  tools: []
});

/**
 * One night: input, read issues, read the gate, triage (agent), hand off, report (agent).
 * With no edges, defineWorkflow connects the steps in order, one per superstep, and the runner
 * saves a checkpoint after each, which is what a restart resumes from.
 */
export function nightWorkflow({ triageModelId, reportModelId, maxHandoffs }) {
  return defineWorkflow({
    id: "tech-debt-night",
    name: "Tech debt night crew",
    steps: [
      inputStep(),
      toolStep("fetch_issues", "fetch_issues", {
        arguments: { epoch: "{{input.epoch}}" },
        retry: RETRY
      }),
      toolStep("gate", "quality_gate", { arguments: { epoch: "{{input.epoch}}" }, retry: RETRY }),
      agentStep("triage", triagerSpec(triageModelId, maxHandoffs), {
        input:
          "Night {{input.epoch}}. Quality gate: {{nodes.gate.content.status}}.\n" +
          "Safe candidates:\n{{nodes.fetch_issues.content.digest}}"
      }),
      toolStep("handoff", "handoff_to_tirion", {
        arguments: {
          epoch: "{{input.epoch}}",
          picks: "{{nodes.triage.content}}",
          candidatesJson: "{{nodes.fetch_issues.content.candidatesJson}}",
          gateStatus: "{{nodes.gate.content.status}}"
        }
      }),
      agentStep("report", reporterSpec(reportModelId), {
        input:
          "Night {{input.epoch}}. Quality gate: {{nodes.gate.content.status}}. " +
          "Open issues: {{nodes.fetch_issues.content.totalOpen}}, safe candidates: " +
          "{{nodes.fetch_issues.content.candidateCount}}. Result: {{nodes.handoff.content.summary}}"
      }),
      outputStep("final", { inputFrom: "nodes.report.content" })
    ]
  }).workflow;
}
