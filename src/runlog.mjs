import { join } from "node:path";
import { appendJsonLine, safeName, utcStamp } from "./files.mjs";

/**
 * A timestamped log of every step of one attempt. One JSON object per line:
 * runs/<UTC stamp>-<night>.log.jsonl. A resumed attempt gets its own file.
 */
export function createRunLog(runsDir, label, clock = () => new Date()) {
  const file = join(runsDir, `${utcStamp(clock())}-${safeName(label)}.log.jsonl`);
  return {
    file,
    write(level, step, message, data) {
      appendJsonLine(file, {
        ts: clock().toISOString(),
        level,
        step,
        message,
        ...(data === undefined ? {} : { data })
      });
    }
  };
}

const LOGGED_KINDS = new Set([
  "workflow.started",
  "workflow.step.started",
  "workflow.step.retrying",
  "workflow.step.finished",
  "workflow.step.failed",
  "workflow.checkpointed",
  "workflow.finished",
  "workflow.failed"
]);

/** Turns a workflow event into a log line. Step outputs are not logged: they can hold issue text. */
export function logWorkflowEvent(log, event) {
  if (!LOGGED_KINDS.has(event.kind)) return;
  const failed = event.kind.endsWith("failed");
  log.write(failed ? "error" : "info", event.nodeId ?? "workflow", event.kind, {
    superstep: event.superstep,
    attempt: event.attempt,
    next: event.nextNodeIds,
    phase: event.checkpoint?.phase,
    error: event.error
  });
}
