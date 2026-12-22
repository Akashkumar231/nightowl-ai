import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { safeName } from "./files.mjs";

const run = promisify(execFile);
const COMMAND_TIMEOUT_MS = 10 * 60_000;

/** The task Tirion receives for one issue. It states the gate rule as an acceptance criterion. */
export function briefFor(issue, { epoch, gateStatus, reason }) {
  return [
    `# Fix SonarQube issue ${issue.key}`,
    "",
    `Night: ${epoch}`,
    `Rule: ${issue.rule} (${issue.severity} ${issue.type}, estimated ${issue.effort})`,
    `Location: ${issue.component}${issue.line ? `, line ${issue.line}` : ""}`,
    `Message: ${issue.message}`,
    reason ? `Why it was picked: ${reason}` : "",
    `Quality gate when picked: ${gateStatus}`,
    "",
    "## Acceptance criteria",
    "- Make the smallest change that resolves this one issue; do not refactor around it.",
    "- Behaviour stays the same: the existing tests pass, and add one if the change is not covered.",
    "- Do not introduce new SonarQube issues, and do not lower coverage.",
    "- The SonarQube quality gate must stay green after the change; if you cannot keep it green, revert and report why.",
    "- If the issue turns out not to be safe to fix mechanically, stop and say so instead of guessing.",
    ""
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");
}

/**
 * Hands the picked issues to Tirion. Each handoff is a brief file under handoffs/<night>/, plus an
 * optional command run. A `.done` marker is written only after the handoff succeeded, so a restart
 * after a crash skips finished handoffs and repeats only the unfinished one.
 */
export async function handOff(accepted, context, { handoffDir, command, args }) {
  const dir = join(handoffDir, safeName(context.epoch));
  mkdirSync(dir, { recursive: true });
  const results = [];
  for (const { issue, reason } of accepted) {
    const brief = resolve(dir, `${safeName(issue.key)}.md`);
    const marker = `${brief}.done`;
    if (existsSync(marker)) {
      results.push({ key: issue.key, status: "already_handed_off" });
      continue;
    }
    writeFileSync(brief, briefFor(issue, { ...context, reason }));
    if (!command) {
      // A brief on disk is not a handoff: nothing ran, so there is no marker and no "handed_off".
      results.push({ key: issue.key, status: "brief_written", brief });
      continue;
    }
    if (command) {
      try {
        await run(command, args.map((arg) => arg.replaceAll("{brief}", brief)), { timeout: COMMAND_TIMEOUT_MS });
      } catch (error) {
        results.push({ key: issue.key, status: "failed", error: String(error.message).split("\n")[0] });
        continue;
      }
    }
    writeFileSync(marker, new Date().toISOString());
    results.push({ key: issue.key, status: "handed_off", brief });
  }
  return results;
}
