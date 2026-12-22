import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, normalize, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { BRIEF_FILE_NAME, captureChanges, describeRepository, maskSecrets } from "./git-ops.mjs";
import { briefFor } from "../tirion.mjs";

const execFileAsync = promisify(execFile);

/** Credentials Tirion must never inherit: it edits code, it does not push or call SonarCloud. */
const WITHHELD_ENV = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "SONAR_TOKEN",
  "SPRINGPETCLINIC_PAT",
  "ACTIONS_RUNTIME_TOKEN",
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN"
];

/** A failure of the Tirion step. `code` says why; none of these is an approval decision. */
export class TirionError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = "TirionError";
    this.code = code;
    this.details = details;
  }
}

export function tirionEnvironment(env = process.env) {
  const clean = { ...env };
  for (const name of WITHHELD_ENV) delete clean[name];
  return clean;
}

/** Fills {brief}, {repo} and {issue} in every argument (all occurrences). */
export function substituteArgs(args, { briefPath, worktreePath, issueKey }) {
  return (args && args.length > 0 ? args : ["{brief}"]).map((arg) =>
    arg.replaceAll("{brief}", briefPath).replaceAll("{repo}", worktreePath).replaceAll("{issue}", issueKey)
  );
}

/**
 * Runs Tirion once in the worktree. Any non-zero exit, including exit code 1, is a failed run:
 * a run that could not start, signed out, or crashed must not read as a decision about the change.
 */
export async function runTirion(
  { command, args, worktreePath, briefPath, issueKey, timeoutMs = 600_000 },
  { exec = execFileAsync, env = process.env } = {}
) {
  if (!command) throw new TirionError("CONFIG_MISSING", "TIRION_COMMAND is not configured");
  const finalArgs = substituteArgs(args, { briefPath, worktreePath, issueKey });
  try {
    const { stdout } = await exec(command, finalArgs, {
      cwd: worktreePath,
      timeout: timeoutMs,
      encoding: "utf-8",
      maxBuffer: 20 * 1024 * 1024,
      env: tirionEnvironment(env)
    });
    return { exitCode: 0, output: String(stdout ?? "").slice(-2000) };
  } catch (error) {
    const secrets = Object.values(env).filter((value) => typeof value === "string");
    const tail = maskSecrets(String(error.stderr || error.message || "").trim().split("\n").slice(-3).join(" | "), secrets);
    if (error.code === "ENOENT") {
      throw new TirionError("TIRION_UNAVAILABLE", "the Tirion executable was not found on this machine", { command });
    }
    if (error.killed || error.signal === "SIGTERM" || error.code === "ETIMEDOUT") {
      throw new TirionError("TIRION_TIMEOUT", `Tirion did not finish within ${Math.round(timeoutMs / 60_000)} minutes`, {
        timeoutMs
      });
    }
    throw new TirionError("TIRION_FAILED", `Tirion exited with code ${error.code ?? "unknown"}: ${tail}`, {
      exitCode: error.code
    });
  }
}

/** The target must be named, and it must not be the repository NightOwl itself runs from. */
export function assertTargetAllowed({ targetRepo, selfRepo }) {
  if (!targetRepo) {
    throw new TirionError("CONFIG_MISSING", "no target repository is configured (set TARGET_REPO to owner/repo)");
  }
  if (selfRepo && selfRepo.toLowerCase() === targetRepo.toLowerCase()) {
    throw new TirionError("TARGET_IS_SELF", `${targetRepo} is NightOwl's own repository; refusing to modify it`);
  }
}

const samePath = (a, b) => normalize(resolve(a)).replaceAll("\\", "/").toLowerCase() === normalize(resolve(b)).replaceAll("\\", "/").toLowerCase();

/**
 * Confirms Tirion would run inside a checkout of the target repository and nowhere else: the worktree
 * is its own git top-level (not a folder inside NightOwl's checkout), and its origin is the target.
 */
export async function assertIsolatedWorktree({ worktreePath, appRoot, targetRepo, selfRepo }, { exec = execFileAsync } = {}) {
  assertTargetAllowed({ targetRepo, selfRepo });
  if (appRoot) {
    const rel = relative(resolve(worktreePath), resolve(appRoot));
    if (rel === "" || !rel.startsWith("..")) {
      throw new TirionError("ISOLATION_VIOLATION", "the worktree is, or contains, the NightOwl application folder");
    }
  }
  const { top, origin } = await describeRepository(worktreePath, { exec });
  if (!samePath(top, worktreePath)) {
    throw new TirionError("ISOLATION_VIOLATION", "the worktree is not its own git repository root");
  }
  const lower = origin.toLowerCase();
  if (!lower.includes(`${targetRepo.toLowerCase()}`)) {
    throw new TirionError("ISOLATION_VIOLATION", `the worktree's origin is not ${targetRepo}`);
  }
  if (selfRepo && lower.includes(selfRepo.toLowerCase()) && selfRepo.toLowerCase() !== targetRepo.toLowerCase()) {
    throw new TirionError("ISOLATION_VIOLATION", "the worktree's origin is NightOwl's own repository");
  }
  return { top, origin };
}

/**
 * Generates a proposed change for one issue: writes the brief into the worktree, runs Tirion there and
 * captures what it changed as validated file changes. Nothing here is applied anywhere else.
 */
export async function generateChangesWithTirion({ issue, context, worktreePath, tirion, appRoot, targetRepo, selfRepo }, deps = {}) {
  await (deps.assertIsolated ?? assertIsolatedWorktree)({ worktreePath, appRoot, targetRepo, selfRepo }, deps);
  const brief = briefFor(issue, context);
  writeFileSync(join(worktreePath, BRIEF_FILE_NAME), brief);
  const run = deps.runTirion ?? runTirion;
  await run(
    {
      command: tirion?.command,
      args: tirion?.args,
      worktreePath,
      briefPath: join(worktreePath, BRIEF_FILE_NAME),
      issueKey: issue.key,
      timeoutMs: tirion?.timeoutMs
    },
    deps
  );
  const captured = await (deps.captureChanges ?? captureChanges)(worktreePath, deps);
  return { brief, ...captured };
}
