import { join } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry
} from "@future-agi/omega-core";
import { appendJsonLine, readJson, safeName, writeJsonAtomic } from "./files.mjs";
import { openLedger } from "./ledger.mjs";
import { buildModels } from "./models.mjs";
import { createRunLog, logWorkflowEvent } from "./runlog.mjs";
import { generateMorningReport, writeMorningReports } from "./morning-report.mjs";
import { createTools } from "./tools.mjs";
import { nightWorkflow, reporterSpec, triagerSpec } from "./workflow.mjs";

export const epochDir = (config, epoch) => join(config.stateDir, "epochs", safeName(epoch));

/**
 * The checkpoint saver. The runner awaits onEvent, so each checkpoint is on disk before the next
 * superstep starts; a temp file plus a rename means a kill mid-write leaves the previous
 * checkpoint intact. checkpoints.jsonl keeps the history for inspection.
 */
function checkpointSaver(dir, log) {
  return (event) => {
    logWorkflowEvent(log, event);
    if (event.kind !== "workflow.checkpointed") return;
    writeJsonAtomic(join(dir, "checkpoint.json"), {
      workflowRunId: event.workflowRunId,
      checkpoint: event.checkpoint
    });
    appendJsonLine(join(dir, "checkpoints.jsonl"), {
      at: event.timestamp,
      phase: event.checkpoint.phase,
      superstep: event.checkpoint.superstep,
      next: event.checkpoint.nextNodeIds
    });
  };
}

function assembleRunner({ config, models, tools, onEvent }) {
  const registry = new ToolRegistry();
  for (const definition of tools) registry.register(definition);
  const providers = new ProviderRegistry();
  for (const provider of models.providers) providers.register(provider);
  const runtime = new OmegaRuntime({ tools: registry, providers });
  const workflow = nightWorkflow({
    triageModelId: models.triage.id,
    reportModelId: models.report.id,
    maxHandoffs: config.limits.maxHandoffs
  });
  const agents = [
    triagerSpec(models.triage.id, config.limits.maxHandoffs),
    reporterSpec(models.report.id)
  ];
  return { workflow, runner: new AgentWorkflowRunner({ runtime, agents, onEvent }) };
}

/**
 * Runs one night, or continues it from its last saved checkpoint.
 * Returns { status: "succeeded" | "failed" | "already_finished" | "abandoned", resumed, logFile }.
 */
export async function runNight(config, epoch, { fetchImpl, now = () => new Date(), propose } = {}) {
  const dir = epochDir(config, epoch);
  const metaFile = join(dir, "meta.json");
  const meta = readJson(metaFile) ?? { epoch, attempts: 0 };
  const log = createRunLog(config.runsDir, epoch, now);

  if (meta.status === "finished") {
    log.write("info", "night", "already finished; nothing to do");
    return { status: "already_finished", resumed: false, logFile: log.file };
  }
  if (meta.attempts >= config.limits.maxAttempts) {
    log.write("error", "night", "abandoned: attempts exhausted", { attempts: meta.attempts });
    return { status: "abandoned", resumed: false, logFile: log.file };
  }

  writeJsonAtomic(metaFile, { ...meta, attempts: meta.attempts + 1, status: "running", startedAt: now().toISOString() });
  const saved = readJson(join(dir, "checkpoint.json"));
  const resumed = saved !== undefined && saved.checkpoint.phase !== "finished";
  const models = buildModels(config);
  const tools = createTools({ config, ledger: openLedger(config.stateDir), fetchImpl, now, ...(propose ? { propose } : {}) });
  const { workflow, runner } = assembleRunner({ config, models, tools, onEvent: checkpointSaver(dir, log) });

  log.write("info", "night", resumed ? "resuming from saved checkpoint" : "starting", {
    epoch,
    attempt: meta.attempts + 1,
    model: models.mode,
    ...(resumed ? { superstep: saved.checkpoint.superstep, next: saved.checkpoint.nextNodeIds } : {})
  });

  try {
    const result = resumed
      ? await runner.resume(workflow, { input: saved.checkpoint.state.input }, { checkpoint: saved.checkpoint })
      : await runner.run(workflow, { input: { epoch } });
    const succeeded = result.status === "succeeded";
    writeJsonAtomic(metaFile, {
      ...readJson(metaFile),
      status: succeeded ? "finished" : "failed",
      finishedAt: now().toISOString()
    });
    if (succeeded) writeJsonAtomic(join(dir, "result.json"), { epoch, report: result.output });
    log.write(succeeded ? "info" : "error", "night", `run ${result.status}`, succeeded ? { report: result.output } : undefined);
    return { status: succeeded ? "succeeded" : "failed", resumed, logFile: log.file, output: result.output };
  } catch (error) {
    writeJsonAtomic(metaFile, { ...readJson(metaFile), status: "failed", error: error.message });
    log.write("error", "night", "run threw", { error: error.message });
    return { status: "failed", resumed, logFile: log.file, error: error.message };
  }
}
