import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** The brief Tirion reads lives in the worktree; it is never part of a proposed change. */
export const BRIEF_FILE_NAME = ".tirion-brief.md";

const AUTHOR = ["-c", "user.name=NightOwl AI", "-c", "user.email=nightowl-ai@users.noreply.github.com"];

const git = (exec, worktreePath, args, options = {}) =>
  exec("git", ["-C", worktreePath, ...args], {
    maxBuffer: 20 * 1024 * 1024,
    timeout: 120_000,
    encoding: "utf-8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    ...options
  });

/** Replaces every secret value (6+ characters) in a message so a log line never carries it. */
export function maskSecrets(text, secrets = []) {
  let masked = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 6) masked = masked.split(secret).join("***");
  }
  return masked;
}

/** The absolute path of `file` inside the worktree, or an error when it would leave it. */
export function pathInside(worktreePath, file) {
  if (typeof file !== "string" || file === "" || isAbsolute(file) || file.includes("\0")) {
    throw new Error(`Unsafe file path: ${JSON.stringify(file)}`);
  }
  const root = resolve(worktreePath);
  const target = resolve(root, file);
  const rel = relative(root, target);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`File path escapes the worktree: ${file}`);
  if (rel.split(/[\\/]/).includes(".git")) throw new Error(`File path points into .git: ${file}`);
  return target;
}

/** Every changed or new path of the worktree: [{ status, file }]. Rename sources are consumed. */
export async function listChangedFiles(worktreePath, { exec = execFileAsync } = {}) {
  const { stdout } = await git(exec, worktreePath, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const parts = stdout.split("\0").filter((part) => part !== "");
  const entries = [];
  for (let i = 0; i < parts.length; i += 1) {
    const status = parts[i].slice(0, 2).trim();
    const file = parts[i].slice(3);
    if (status.startsWith("R") || status.startsWith("C")) i += 1;
    entries.push({ status, file });
  }
  return entries;
}

/**
 * Turns what Tirion changed in a worktree into validated file changes
 * ({ file, originalContent, newContent, isNew }). Deletions, renames and binary files are not
 * supported and are reported in `rejected` instead of being passed on.
 */
export async function captureChanges(worktreePath, { exec = execFileAsync, readFile = readFileSync } = {}) {
  const entries = (await listChangedFiles(worktreePath, { exec })).filter((entry) => entry.file !== BRIEF_FILE_NAME);
  const files = [];
  const rejected = [];
  for (const { status, file } of entries) {
    if (status.includes("D")) {
      rejected.push({ file, reason: "DELETION_NOT_SUPPORTED" });
      continue;
    }
    if (status.startsWith("R") || status.startsWith("C")) {
      rejected.push({ file, reason: "RENAME_NOT_SUPPORTED" });
      continue;
    }
    let newContent;
    try {
      newContent = readFile(pathInside(worktreePath, file), "utf8");
    } catch (error) {
      rejected.push({ file, reason: `UNREADABLE: ${error.message}` });
      continue;
    }
    if (newContent.includes("\0")) {
      rejected.push({ file, reason: "BINARY_NOT_SUPPORTED" });
      continue;
    }
    const isNew = status === "??" || status.includes("A");
    const originalContent = isNew ? "" : (await git(exec, worktreePath, ["show", `HEAD:${file}`])).stdout;
    if (!isNew && originalContent === newContent) continue;
    files.push({ file, originalContent, newContent, isNew });
  }
  return { files, rejected };
}

/** Stages exactly `files`, commits them as NightOwl AI and returns the commit hash. */
export async function stageAndCommit(worktreePath, files, message, { exec = execFileAsync } = {}) {
  if (!Array.isArray(files) || files.length === 0) throw new Error("Nothing to commit: no files were approved");
  await git(exec, worktreePath, ["add", "--", ...files]);
  await git(exec, worktreePath, [...AUTHOR, "commit", "-m", message]);
  const { stdout } = await git(exec, worktreePath, ["rev-parse", "HEAD"]);
  return stdout.trim();
}

/** Pushes the remediation branch. Credentials come from the git credential helper, never from the URL. */
export async function pushBranch(worktreePath, branch, { exec = execFileAsync, secrets = [] } = {}) {
  try {
    await git(exec, worktreePath, ["push", "--set-upstream", "origin", branch], { timeout: 180_000 });
  } catch (error) {
    throw new Error(`git push failed: ${maskSecrets(String(error.message).split("\n")[0], secrets)}`);
  }
}

/** The top-level folder git resolves for the worktree and the URL of its origin. */
export async function describeRepository(worktreePath, { exec = execFileAsync } = {}) {
  const top = (await git(exec, worktreePath, ["rev-parse", "--show-toplevel"])).stdout.trim();
  const origin = (await git(exec, worktreePath, ["remote", "get-url", "origin"])).stdout.trim();
  return { top, origin };
}
