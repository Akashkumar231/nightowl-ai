import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, readlinkSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Setup isolated worktree for one issue.
 * Creates a bare clone and a worktree, returning paths and metadata.
 *
 * @param {Object} config - Configuration object
 * @param {Object} config.github - GitHub configuration
 * @param {string} config.github.repo - Repository in "owner/repo" format
 * @param {Object} issue - SonarQube issue object
 * @param {string} issue.key - Issue key (e.g., "AX-001")
 * @param {string} epoch - Epoch identifier (e.g., "night-1")
 * @returns {Promise<{worktreePath: string, branchName: string, mainCheckout: string, metadata: Object}>}
 * @throws {Error} If repo URL is invalid, clone fails, or git operations fail
 */
export async function setupWorktree(config, issue, epoch) {
  if (!config?.github?.repo) {
    throw new Error("config.github.repo is required");
  }
  if (!issue?.key) {
    throw new Error("issue.key is required");
  }
  if (!epoch) {
    throw new Error("epoch is required");
  }

  const { key: issueKey } = issue;
  const repoSpec = config.github.repo;
  
  // Detect if this is a local path
  const isLocalPath = repoSpec.startsWith("/") || repoSpec.startsWith(".") || repoSpec.includes("\\") || (repoSpec.length > 1 && repoSpec[1] === ":");
  
  // Support both GitHub URLs and local paths for testing
  const repoUrl = isLocalPath ? repoSpec : `https://github.com/${repoSpec}.git`;
  const branchName = `fix/sonarqube-${issueKey}`;

  // Validate repo spec format (skip for local paths)
  if (!isLocalPath) {
    if (typeof repoSpec !== "string" || !repoSpec.includes("/") || repoSpec.split("/").length !== 2) {
      throw new Error(`Invalid repo format: ${repoSpec}. Expected "owner/repo".`);
    }
  }

  // Create directory structure: repos/{epoch}/{issue-key}/
  const baseDir = join(process.cwd(), "repos", epoch, issueKey);
  const mainCheckout = join(baseDir, "main");
  const worktreePath = join(baseDir, `worktree-${issueKey}`);

  // Ensure base directory exists
  mkdirSync(baseDir, { recursive: true });

  try {
    // Clone bare repo to main checkout
    if (!existsSync(mainCheckout)) {
      // Retry logic for transient failures (e.g., MSYS2 conflicts)
      let lastError;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const { stdout } = await execFileAsync("git", ["clone", "--quiet", repoUrl, mainCheckout], {
            maxBuffer: 10 * 1024 * 1024,
            timeout: 60000
          });
          break; // Success, exit retry loop
        } catch (error) {
          lastError = error;
          if (attempt < 3) {
            // Wait before retry (exponential backoff)
            await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt - 1) * 100));
          }
        }
      }
      if (lastError && !existsSync(join(mainCheckout, ".git"))) {
        throw lastError;
      }
    }

    // Verify main checkout exists
    if (!existsSync(join(mainCheckout, ".git"))) {
      throw new Error("Failed to clone repository");
    }

    // Create worktree from main checkout
    if (!existsSync(worktreePath)) {
      await execFileAsync("git", ["-C", mainCheckout, "worktree", "add", "-b", branchName, worktreePath], {
        maxBuffer: 10 * 1024 * 1024,
        timeout: 30000
      });
    }

    // Verify worktree was created
    if (!existsSync(join(worktreePath, ".git"))) {
      throw new Error("Failed to create worktree");
    }

    return {
      worktreePath,
      branchName,
      mainCheckout,
      metadata: {
        issueKey,
        epoch,
        repo: repoSpec,
        createdAt: new Date().toISOString()
      }
    };
  } catch (error) {
    // Cleanup on failure
    if (existsSync(baseDir)) {
      try {
        rmSync(baseDir, { recursive: true, force: false });
      } catch {
        // Ignore cleanup errors
      }
    }
    throw new Error(`Failed to setup worktree: ${error.message}`);
  }
}

/**
 * Get modified files and commit info from the worktree.
 * Returns list of files relative to repo root with change statistics.
 *
 * @param {string} worktreePath - Path to the worktree directory
 * @param {string} [baseBranch='main'] - Base branch to compare against
 * @returns {Promise<{files: string[], additions: number, deletions: number, shortHash: string, message: string}>}
 * @throws {Error} If git operations fail or path is invalid
 */
export async function getCommitInfo(worktreePath, baseBranch = "main") {
  if (!worktreePath || typeof worktreePath !== "string") {
    throw new Error("worktreePath is required");
  }

  if (!existsSync(worktreePath)) {
    throw new Error(`Worktree path does not exist: ${worktreePath}`);
  }

  if (!existsSync(join(worktreePath, ".git"))) {
    throw new Error("Not a git repository");
  }

  try {
    // Get list of modified files
    const { stdout: filesOutput } = await execFileAsync(
      "git",
      ["-C", worktreePath, "diff", "--name-only", `${baseBranch}...HEAD`],
      { maxBuffer: 10 * 1024 * 1024, timeout: 10000 }
    );

    const files = filesOutput
      .trim()
      .split("\n")
      .filter((f) => f.length > 0);

    // Get stats
    const { stdout: statOutput } = await execFileAsync(
      "git",
      ["-C", worktreePath, "diff", "--stat", `${baseBranch}...HEAD`],
      { maxBuffer: 10 * 1024 * 1024, timeout: 10000 }
    );

    // Parse diff stat output: format is like "file.js | X ++++ (or similar)"
    // Also handles format: "file.js | 5 +++++"
    let additions = 0;
    let deletions = 0;
    for (const line of statOutput.split("\n")) {
      // Match: file.js | 5 +++++
      let match = line.match(/\|\s+(\d+)\s+([+\-]+)/);
      if (match) {
        const count = Number.parseInt(match[1], 10);
        const symbols = match[2];
        if (symbols.includes("+")) {
          additions += count;
        } else if (symbols.includes("-")) {
          deletions += count;
        }
      }
    }

    // Get current commit info
    const { stdout: hashOutput } = await execFileAsync(
      "git",
      ["-C", worktreePath, "rev-parse", "--short", "HEAD"],
      { maxBuffer: 1024, timeout: 5000 }
    );

    const { stdout: messageOutput } = await execFileAsync(
      "git",
      ["-C", worktreePath, "log", "-1", "--format=%B"],
      { maxBuffer: 10 * 1024, timeout: 5000 }
    );

    return {
      files,
      additions,
      deletions,
      shortHash: hashOutput.trim(),
      message: messageOutput.trim()
    };
  } catch (error) {
    throw new Error(`Failed to get commit info: ${error.message}`);
  }
}

/**
 * Validate the working directory is safe and isolated.
 * Ensures we're on a feature branch, not on main/master, and no symlinks exist.
 *
 * @param {string} worktreePath - Path to the worktree directory
 * @param {string} [mainBranchName='main'] - Name of the main branch
 * @returns {Promise<{valid: boolean, branch: string, isolation: string}>}
 * @throws {Error} If validation fails
 */
export async function validateIsolation(worktreePath, mainBranchName = "main") {
  if (!worktreePath || typeof worktreePath !== "string") {
    throw new Error("worktreePath is required");
  }

  if (!existsSync(worktreePath)) {
    throw new Error(`Worktree path does not exist: ${worktreePath}`);
  }

  if (!existsSync(join(worktreePath, ".git"))) {
    throw new Error("Not a git repository");
  }

  try {
    // Get current branch
    const { stdout: branchOutput } = await execFileAsync(
      "git",
      ["-C", worktreePath, "rev-parse", "--abbrev-ref", "HEAD"],
      { maxBuffer: 1024, timeout: 5000 }
    );

    const currentBranch = branchOutput.trim();

    // Check if on main or master branch
    if (currentBranch === mainBranchName || currentBranch === "master") {
      throw new Error(`Cannot operate on main branch: ${currentBranch}`);
    }

    // Validate .git file/directory for Git worktrees
    // .git can be either a directory (main checkout) or a regular file with gitdir: reference (worktree)
    const gitDir = join(worktreePath, ".git");
    
    if (!existsSync(gitDir)) {
      throw new Error(".git does not exist");
    }
    
    // Check if .git is a symlink (remote worktree detected - not allowed)
    try {
      const stat = readlinkSync(gitDir, { encoding: null });
      // If readlinkSync succeeds without throwing, it's a symlink
      throw new Error(".git is a symlink (remote worktree detected)");
    } catch (err) {
      // EINVAL means it's not a symlink (expected for local worktrees)
      if (err.code !== "EINVAL") {
        throw err; // Re-throw if it's a different error
      }
      // Otherwise, it's a regular file or directory - proceed
    }

    // Check if we're in a worktree by looking for .git being a file (gitdir pointer)
    // This is valid and expected
    const isWorktree = !existsSync(join(gitDir, "config"));

    return {
      valid: true,
      branch: currentBranch,
      isolation: isWorktree ? "worktree" : "main"
    };
  } catch (error) {
    throw new Error(`Isolation validation failed: ${error.message}`);
  }
}

/**
 * Cleanup worktree after handoff.
 * Removes the worktree directory safely (non-destructively).
 *
 * @param {string} worktreePath - Path to the worktree directory
 * @param {string} mainCheckout - Path to the main checkout (for cleanup reference)
 * @returns {Promise<{removed: boolean, cleanedAt: string}>}
 * @throws {Error} If cleanup fails or paths are invalid
 */
export async function cleanupWorktree(worktreePath, mainCheckout) {
  if (!worktreePath || typeof worktreePath !== "string") {
    throw new Error("worktreePath is required");
  }

  if (!mainCheckout || typeof mainCheckout !== "string") {
    throw new Error("mainCheckout is required");
  }

  if (!existsSync(mainCheckout)) {
    throw new Error(`Main checkout path does not exist: ${mainCheckout}`);
  }

  if (!existsSync(join(mainCheckout, ".git"))) {
    throw new Error("Main checkout is not a git repository");
  }

  try {
    // Remove worktree using git worktree remove
    if (existsSync(worktreePath)) {
      await execFileAsync("git", ["-C", mainCheckout, "worktree", "remove", worktreePath], {
        maxBuffer: 1024,
        timeout: 10000
      });
    }

    // Verify worktree is gone
    if (existsSync(worktreePath)) {
      throw new Error("Failed to remove worktree");
    }

    return {
      removed: true,
      cleanedAt: new Date().toISOString()
    };
  } catch (error) {
    throw new Error(`Failed to cleanup worktree: ${error.message}`);
  }
}
