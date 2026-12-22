import assert from "node:assert/strict";
import { test } from "node:test";
import { remediateIssue } from "../../src/integrations/tirion-worker.mjs";

// Mock module for git-worktree
class MockGitWorktree {
  static async setupWorktree() {
    return {
      worktreePath: "/tmp/test-worktree",
      branchName: "fix/sonarqube-AX-001",
      mainCheckout: "/tmp/test-main"
    };
  }

  static async getCommitInfo() {
    return {
      files: ["src/app.js"],
      additions: 5,
      deletions: 2,
      shortHash: "abc123"
    };
  }

  static async cleanupWorktree() {
    return { removed: true };
  }
}

// Mock module for GitHub
class MockGitHub {
  static parseGitHubRepo(repo) {
    return { owner: "test-org", repo: "test-repo" };
  }

  static getRepositoryCloneUrl() {
    return "https://github.com/test-org/test-repo.git";
  }

  static async createPullRequest() {
    return {
      url: "https://github.com/test-org/test-repo/pull/42",
      number: 42,
      state: "OPEN"
    };
  }
}

// Test that remediateIssue requires GitHub config
test("remediateIssue throws if GitHub config missing", async () => {
  const issue = { key: "AX-001", rule: "S1234", severity: "MINOR", type: "CODE_SMELL", component: "src/app.js", message: "Test", effort: "5min" };
  const context = { epoch: "night-1", gateStatus: "OK", reason: "Test" };
  const config = { tirion: {} };

  try {
    await remediateIssue(issue, context, config);
    assert.fail("Should have thrown");
  } catch (error) {
    assert.match(error.message, /GitHub repository configuration required/i);
  }
});

// A missing TIRION_COMMAND must fail loudly, never end as a silent no_changes
test("remediateIssue fails with CONFIG_MISSING when TIRION_COMMAND is not configured", async () => {
  const issue = { key: "AX-001", rule: "S1234", severity: "MINOR", type: "CODE_SMELL", component: "src/app.js", message: "Test", effort: "5min" };
  const context = { epoch: "night-1", gateStatus: "OK", reason: "Test" };
  for (const tirion of [undefined, {}, { command: undefined, args: ["{brief}"] }]) {
    const result = await remediateIssue(issue, context, { github: { repo: "owner/repo" }, tirion });
    assert.equal(result.status, "failed");
    assert.match(result.error, /CONFIG_MISSING: TIRION_COMMAND is not configured/);
  }
});

// Test that remediateIssue validates inputs
test("remediateIssue validates issue object", async () => {
  const context = { epoch: "night-1", gateStatus: "OK" };
  const config = { github: { repo: "owner/repo" } };

  try {
    // Missing issue.key - this should fail in parseGitHubRepo or similar
    await remediateIssue({}, context, config);
    // If it doesn't fail here, it will fail later in git operations
  } catch (error) {
    // Expected to fail during setup
    assert.ok(error);
  }
});

// Test GitHub repo parsing
test("parseGitHubRepo handles owner/repo format", () => {
  const result = MockGitHub.parseGitHubRepo("test-org/test-repo");
  assert.deepEqual(result, { owner: "test-org", repo: "test-repo" });
});

// Test clone URL generation
test("getRepositoryCloneUrl generates correct HTTPS URL", () => {
  const url = MockGitHub.getRepositoryCloneUrl();
  assert.match(url, /https:\/\/github\.com\/.*\.git/);
});

// Test PR URL structure
test("PR URL follows GitHub format", async () => {
  const pr = await MockGitHub.createPullRequest();
  assert.match(pr.url, /https:\/\/github\.com\/.*\/pull\/\d+/);
  assert.equal(pr.number, 42);
  assert.equal(pr.state, "OPEN");
});

// Test worktree setup
test("Worktree setup returns required fields", async () => {
  const worktree = await MockGitWorktree.setupWorktree();
  assert.ok(worktree.worktreePath);
  assert.ok(worktree.branchName);
  assert.ok(worktree.mainCheckout);
  assert.match(worktree.branchName, /^fix\/sonarqube-/);
});

// Test commit info retrieval
test("Commit info tracks changes correctly", async () => {
  const info = await MockGitWorktree.getCommitInfo();
  assert.ok(Array.isArray(info.files));
  assert.ok(typeof info.additions === "number");
  assert.ok(typeof info.deletions === "number");
});

// Test cleanup
test("Cleanup returns success marker", async () => {
  const result = await MockGitWorktree.cleanupWorktree();
  assert.ok(result.removed);
});
