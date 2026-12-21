import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import {
  cleanupWorktree,
  getCommitInfo,
  setupWorktree,
  validateIsolation
} from "../../src/integrations/git-worktree.mjs";

const execFileAsync = promisify(execFile);

let tempDir;
let testRepoPath;
let config;

/**
 * Create a minimal git repository for testing.
 */
async function createTestRepo(path) {
  mkdirSync(path, { recursive: true });
  await execFileAsync("git", ["init", "--initial-branch=main", path], { cwd: path });

  const readmePath = join(path, "README.md");
  writeFileSync(readmePath, "# Test Repo\\n");
  await execFileAsync("git", ["add", "README.md"], { cwd: path });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: path });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: path });
  await execFileAsync("git", ["commit", "-m", "Initial commit"], { cwd: path });

  return path;
}

before(async () => {
  tempDir = join(tmpdir(), `nightowl-git-worktree-${Date.now()}`);
  mkdirSync(tempDir, { recursive: true });
  testRepoPath = join(tempDir, "test-repo");
  await createTestRepo(testRepoPath);

  config = {
    github: {
      repo: testRepoPath
    }
  };

  process.chdir(tempDir);
});

after(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Ignore
  }
});

// Core functionality tests
test("setupWorktree creates worktree with correct structure", async () => {
  const issue = { key: "AX-001" };
  const epoch = "night-1";

  const result = await setupWorktree(config, issue, epoch);

  assert.ok(result.worktreePath);
  assert.ok(result.branchName);
  assert.ok(result.mainCheckout);
  assert.ok(result.metadata);
  assert.match(result.branchName, /^fix\/sonarqube-AX-001$/);
  assert.ok(existsSync(result.mainCheckout));
  assert.ok(existsSync(result.worktreePath));

  // Store for later tests
  globalThis.testWorktree1 = result;
});

test("setupWorktree stores correct metadata", async () => {
  const issue = { key: "AX-002" };
  const epoch = "night-2";

  const result = await setupWorktree(config, issue, epoch);

  assert.equal(result.metadata.issueKey, "AX-002");
  assert.equal(result.metadata.epoch, "night-2");
  assert.equal(result.metadata.repo, testRepoPath);
  assert.ok(result.metadata.createdAt);

  globalThis.testWorktree2 = result;
});

test("setupWorktree rejects missing config.github.repo", async () => {
  const badConfig = { github: {} };
  const issue = { key: "AX-003" };
  const epoch = "night-1";

  await assert.rejects(
    () => setupWorktree(badConfig, issue, epoch),
    /config.github.repo is required/
  );
});

test("setupWorktree rejects missing issue.key", async () => {
  const issue = {};
  const epoch = "night-1";

  await assert.rejects(
    () => setupWorktree(config, issue, epoch),
    /issue.key is required/
  );
});

test("setupWorktree rejects missing epoch", async () => {
  const issue = { key: "AX-004" };

  await assert.rejects(
    () => setupWorktree(config, issue, undefined),
    /epoch is required/
  );
});

test("setupWorktree rejects invalid repo format", async () => {
  const badConfig = { github: { repo: "invalid-format" } };
  const issue = { key: "AX-005" };
  const epoch = "night-1";

  await assert.rejects(
    () => setupWorktree(badConfig, issue, epoch),
    /Invalid repo format/
  );
});

test("validateIsolation confirms worktree isolation", async () => {
  if (!globalThis.testWorktree1) {
    return; // Skip if setup failed
  }
  const { worktreePath } = globalThis.testWorktree1;

  const result = await validateIsolation(worktreePath);

  assert.ok(result.valid);
  assert.equal(result.branch, "fix/sonarqube-AX-001");
  assert.equal(result.isolation, "worktree");
});

test("validateIsolation rejects main branch", async () => {
  if (!globalThis.testWorktree1) {
    return; // Skip if setup failed
  }
  const { mainCheckout } = globalThis.testWorktree1;

  await assert.rejects(
    () => validateIsolation(mainCheckout),
    /Cannot operate on main branch/
  );
});

test("validateIsolation rejects nonexistent path", async () => {
  const badPath = join(tempDir, "nonexistent");

  await assert.rejects(
    () => validateIsolation(badPath),
    /Worktree path does not exist/
  );
});

test("validateIsolation rejects non-git directory", async () => {
  const notRepoPath = join(tempDir, "not-a-repo");
  mkdirSync(notRepoPath, { recursive: true });

  await assert.rejects(
    () => validateIsolation(notRepoPath),
    /Not a git repository/
  );

  rmSync(notRepoPath, { recursive: true, force: true });
});

test("getCommitInfo returns empty list when no changes", async () => {
  const { worktreePath } = globalThis.testWorktree1;

  const info = await getCommitInfo(worktreePath);

  assert.ok(Array.isArray(info.files));
  assert.equal(info.additions, 0);
  assert.equal(info.deletions, 0);
});

test("getCommitInfo detects modified files", async () => {
  const { worktreePath } = globalThis.testWorktree2;

  // Create a file in the worktree
  const testFile = join(worktreePath, "test.txt");
  writeFileSync(testFile, "test content\\n");
  await execFileAsync("git", ["add", "test.txt"], { cwd: worktreePath });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: worktreePath });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: worktreePath });
  await execFileAsync("git", ["commit", "-m", "Add test file"], { cwd: worktreePath });

  const info = await getCommitInfo(worktreePath);

  assert.ok(info.files.length > 0);
  assert.ok(info.files.some((f) => f.includes("test.txt")));
});

test("getCommitInfo counts additions", async () => {
  const { worktreePath } = globalThis.testWorktree2;

  const info = await getCommitInfo(worktreePath);

  assert.ok(info.additions > 0);
  assert.ok(typeof info.deletions === "number");
});

test("getCommitInfo returns commit hash and message", async () => {
  const { worktreePath } = globalThis.testWorktree1;

  const info = await getCommitInfo(worktreePath);

  assert.ok(info.shortHash);
  assert.match(info.shortHash, /^[0-9a-f]{7,}$/);
  assert.ok(typeof info.message === "string");
});

test("getCommitInfo rejects nonexistent path", async () => {
  const badPath = join(tempDir, "nonexistent");

  await assert.rejects(
    () => getCommitInfo(badPath),
    /Worktree path does not exist/
  );
});

test("getCommitInfo rejects non-git directory", async () => {
  const notRepoPath = join(tempDir, "not-a-repo-git");
  mkdirSync(notRepoPath, { recursive: true });

  await assert.rejects(
    () => getCommitInfo(notRepoPath),
    /Not a git repository/
  );

  rmSync(notRepoPath, { recursive: true, force: true });
});

test("cleanupWorktree removes worktree directory", async () => {
  const { worktreePath, mainCheckout } = globalThis.testWorktree1;

  assert.ok(existsSync(worktreePath));

  const result = await cleanupWorktree(worktreePath, mainCheckout);

  assert.ok(result.removed);
  assert.ok(result.cleanedAt);
  assert.ok(!existsSync(worktreePath));
});

test("cleanupWorktree rejects missing mainCheckout", async () => {
  const badMainCheckout = join(tempDir, "nonexistent-main");

  await assert.rejects(
    () => cleanupWorktree("/some/worktree", badMainCheckout),
    /Main checkout path does not exist/
  );
});

test("cleanupWorktree rejects non-git mainCheckout", async () => {
  const notRepoPath = join(tempDir, "not-a-repo-cleanup");
  mkdirSync(notRepoPath, { recursive: true });

  await assert.rejects(
    () => cleanupWorktree("/some/worktree", notRepoPath),
    /Main checkout is not a git repository/
  );

  rmSync(notRepoPath, { recursive: true, force: true });
});

test("cleanupWorktree rejects missing worktreePath", async () => {
  const { mainCheckout } = globalThis.testWorktree2;

  await assert.rejects(
    () => cleanupWorktree(undefined, mainCheckout),
    /worktreePath is required/
  );
});

test("cleanupWorktree rejects missing mainCheckout parameter", async () => {
  const { worktreePath } = globalThis.testWorktree2;

  await assert.rejects(
    () => cleanupWorktree(worktreePath, undefined),
    /mainCheckout is required/
  );
});

test("cleanupWorktree returns valid metadata", async () => {
  const { worktreePath, mainCheckout } = globalThis.testWorktree2;

  if (!existsSync(worktreePath)) {
    // Already cleaned up
    return;
  }

  const result = await cleanupWorktree(worktreePath, mainCheckout);

  assert.ok(result.removed === true);
  assert.ok(typeof result.cleanedAt === "string");
  assert.ok(!Number.isNaN(Date.parse(result.cleanedAt)));
});

test("branch name is never main or master", async () => {
  const issue = { key: "AX-100" };
  const epoch = "night-100";

  const result = await setupWorktree(config, issue, epoch);

  assert.notEqual(result.branchName, "main");
  assert.notEqual(result.branchName, "master");

  // Cleanup
  await cleanupWorktree(result.worktreePath, result.mainCheckout);
});

test("isolation prevents main branch operations", async () => {
  const issue = { key: "AX-101" };
  const epoch = "night-101";

  const result = await setupWorktree(config, issue, epoch);
  const { mainCheckout } = result;

  // Should reject validation on main
  await assert.rejects(
    () => validateIsolation(mainCheckout),
    /Cannot operate on main branch/
  );

  // Cleanup
  rmSync(join(mainCheckout, "..", "AX-101"), { recursive: true, force: true });
});

test("multiple worktrees are isolated from each other", async () => {
  const issue1 = { key: "AX-200" };
  const issue2 = { key: "AX-201" };
  const epoch = "night-200";

  const result1 = await setupWorktree(config, issue1, epoch);
  const result2 = await setupWorktree(config, issue2, epoch);

  // Verify they're different
  assert.notEqual(result1.branchName, result2.branchName);
  assert.ok(result1.worktreePath !== result2.worktreePath);

  // Both should be valid
  const info1 = await validateIsolation(result1.worktreePath);
  const info2 = await validateIsolation(result2.worktreePath);

  assert.ok(info1.valid);
  assert.ok(info2.valid);

  // Cleanup
  await cleanupWorktree(result1.worktreePath, result1.mainCheckout);
  await cleanupWorktree(result2.worktreePath, result2.mainCheckout);
});

test("cleanup of one worktree doesn't affect another", async () => {
  const issue1 = { key: "AX-202" };
  const issue2 = { key: "AX-203" };
  const epoch = "night-201";

  const result1 = await setupWorktree(config, issue1, epoch);
  const result2 = await setupWorktree(config, issue2, epoch);

  // Clean up first one
  await cleanupWorktree(result1.worktreePath, result1.mainCheckout);

  // First should be gone
  assert.ok(!existsSync(result1.worktreePath));

  // Second should still exist
  assert.ok(existsSync(result2.worktreePath));

  // Second should still be functional
  const info2 = await validateIsolation(result2.worktreePath);
  assert.ok(info2.valid);

  // Cleanup second
  await cleanupWorktree(result2.worktreePath, result2.mainCheckout);
});
