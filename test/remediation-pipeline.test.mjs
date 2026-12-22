import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.mjs";
import { readJson } from "../src/files.mjs";
import { TirionError } from "../src/integrations/tirion-worker.mjs";
import { openLedger } from "../src/ledger.mjs";
import { candidateFile } from "../src/proposals.mjs";
import { deliverProposal, proposeIssue } from "../src/remediation-pipeline.mjs";

const ISSUE = { key: "AX-1", rule: "java:S1", severity: "MINOR", type: "CODE_SMELL", effort: "5min", component: "src/App.java", message: "m" };
const BASELINE = { totalIssues: 3, codeSmells: 3, severityCounts: { BLOCKER: 0, CRITICAL: 0, MAJOR: 0, MINOR: 3, INFO: 0 }, gateStatus: "OK" };
const SESSION = "auto-20261222T141238Z-9088eb5f";

function setup(extraEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), "nightowl-pipe-"));
  const config = loadConfig(
    { STATE_DIR: join(root, "state"), RUNS_DIR: join(root, "runs"), HANDOFF_DIR: join(root, "handoffs"), TARGET_REPO: "me/petclinic", GITHUB_REPOSITORY: "me/nightowl-ai", TIRION_COMMAND: "tirion", ...extraEnv },
    root
  );
  const worktreePath = join(root, "wt");
  mkdirSync(join(worktreePath, "src"), { recursive: true });
  writeFileSync(join(worktreePath, "src", "App.java"), "old\n");
  writeFileSync(join(worktreePath, "pom.xml"), "<project/>");
  return { root, config, worktreePath, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function makeDeps(worktreePath, overrides = {}) {
  const calls = { cleanup: 0, commit: 0, push: 0, pr: 0, rescan: 0, tests: 0 };
  const deps = {
    calls,
    setupWorktree: async () => ({ worktreePath, branchName: "fix/sonarqube-AX-1", mainCheckout: join(worktreePath, "..", "main") }),
    cleanupWorktree: async () => { calls.cleanup += 1; },
    assertIsolated: async () => {},
    exec: async (command, args) => {
      if (command === "git") return { stdout: ` M src/App.java\0` };
      calls.tests += 1;
      return { stdout: "BUILD SUCCESS" };
    },
    stageAndCommit: async (_wt, files) => { calls.commit += 1; calls.committedFiles = files; return "sha1"; },
    pushBranch: async () => { calls.push += 1; },
    findPullRequest: async () => null,
    createPullRequest: async () => { calls.pr += 1; return { url: "https://github.com/me/petclinic/pull/5", number: 5, state: "DRAFT" }; },
    sonarService: { rescan: async () => { calls.rescan += 1; return { issues: [], gateStatus: "OK" }; } },
    ...overrides
  };
  return deps;
}

const proposal = (over = {}) => ({
  taskId: "AX-1", issue: ISSUE, epoch: "n1", targetRepo: "me/petclinic", branchName: "fix/sonarqube-AX-1", brief: "brief", baseline: BASELINE,
  files: [{ file: "src/App.java", originalContent: "old\n", newContent: "new\n", isNew: false }],
  proposedDiff: { diffFingerprint: "fp-AX-1" }, ...over
});
const evidence = { verified: true, source: "github-actions-approvals-api", decision: "approved", reviewer: "alice", runId: "9", environment: "nightowl-remediation-approval", fingerprint: "fp-AX-1" };
const deliver = (config, deps, p = proposal(), e = evidence) => deliverProposal(config, { proposal: p, sessionId: SESSION, evidence: e }, deps);

test("an approved, verified proposal is applied, committed, pushed and opened as a pull request", async () => {
  const env = setup();
  try {
    const deps = makeDeps(env.worktreePath);
    const result = await deliver(env.config, deps);
    assert.equal(result.status, "success");
    assert.equal(result.pr.number, 5);
    assert.equal(readFileSync(join(env.worktreePath, "src", "App.java"), "utf8"), "new\n");
    assert.deepEqual(deps.calls.committedFiles, ["src/App.java"]);
    assert.equal(deps.calls.rescan, 1);
    assert.equal(deps.calls.tests, 1);
    assert.equal(deps.calls.cleanup, 1);
    // Ledger: recorded only now that a verified fix was delivered.
    assert.deepEqual([...(await openLedger(env.config.stateDir).recentKeys(7))], ["AX-1"]);
  } finally { env.cleanup(); }
});

test("a failing test run means no commit, no push and no pull request", async () => {
  const env = setup();
  try {
    const deps = makeDeps(env.worktreePath, { exec: async (command) => { if (command === "git") return { stdout: " M src/App.java\0" }; throw Object.assign(new Error("tests failed"), { code: 1 }); } });
    const result = await deliver(env.config, deps);
    assert.equal(result.status, "unverified");
    assert.equal(result.verification.tests, "failed");
    assert.equal(deps.calls.commit + deps.calls.push + deps.calls.pr, 0);
    assert.equal((await openLedger(env.config.stateDir).recentKeys(7)).size, 0);
  } finally { env.cleanup(); }
});

test("a SonarCloud rescan failure or missing scanner is unverified, never fixed", async () => {
  const env = setup();
  try {
    for (const [rescan, expected] of [
      [async () => { throw Object.assign(new Error("SCAN_FAILED: boom"), { code: "SCAN_FAILED" }); }, "failed"],
      [async () => { throw Object.assign(new Error("SCANNER_UNAVAILABLE: none"), { code: "SCANNER_UNAVAILABLE" }); }, "unavailable"],
      [async () => ({ issues: [{ key: "AX-1", severity: "MINOR", type: "CODE_SMELL" }], gateStatus: "OK" }), "failed"]
    ]) {
      writeFileSync(join(env.worktreePath, "src", "App.java"), "old\n");
      rmSync(join(env.config.stateDir, "epochs"), { recursive: true, force: true });
      const deps = makeDeps(env.worktreePath, { sonarService: { rescan } });
      const result = await deliver(env.config, deps);
      assert.equal(result.status, "unverified");
      assert.equal(result.verification.rescan, expected);
      assert.equal(deps.calls.pr, 0);
    }
  } finally { env.cleanup(); }
});

test("a missing SonarCloud baseline makes verification unavailable", async () => {
  const env = setup();
  try {
    const result = await deliver(env.config, makeDeps(env.worktreePath), proposal({ baseline: null }));
    assert.equal(result.status, "unverified");
    assert.equal(result.verification.rescan, "unavailable");
  } finally { env.cleanup(); }
});

test("a git diff that differs from the approved list is a failure", async () => {
  const env = setup();
  try {
    const deps = makeDeps(env.worktreePath, { exec: async (command) => ({ stdout: command === "git" ? " M src/App.java\0 M pom.xml\0" : "ok" }) });
    const result = await deliver(env.config, deps);
    assert.equal(result.status, "failed");
    assert.match(result.error, /DIFF_MISMATCH/);
    assert.equal(deps.calls.commit, 0);
  } finally { env.cleanup(); }
});

test("an empty or non-changing proposal is rejected before anything is applied", async () => {
  const env = setup();
  try {
    for (const files of [[], [{ file: "src/App.java", originalContent: "old\n", newContent: "old\n", isNew: false }], [{ file: "../x", originalContent: "a", newContent: "b" }]]) {
      rmSync(join(env.config.stateDir, "epochs"), { recursive: true, force: true });
      const deps = makeDeps(env.worktreePath);
      const result = await deliver(env.config, deps, proposal({ files }));
      assert.equal(result.status, "failed");
      assert.equal(deps.calls.tests + deps.calls.commit, 0);
    }
    assert.equal(readFileSync(join(env.worktreePath, "src", "App.java"), "utf8"), "old\n");
  } finally { env.cleanup(); }
});

test("original content that is not in the file fails without writing anything", async () => {
  const env = setup();
  try {
    const result = await deliver(env.config, makeDeps(env.worktreePath), proposal({ files: [{ file: "src/App.java", originalContent: "missing\n", newContent: "x\n", isNew: false }] }));
    assert.equal(result.status, "failed");
    assert.match(result.error, /content mismatch/);
    assert.equal(readFileSync(join(env.worktreePath, "src", "App.java"), "utf8"), "old\n");
  } finally { env.cleanup(); }
});

test("a change that adds a secret or touches a workflow is not verified", async () => {
  const env = setup();
  try {
    const bad = proposal({ files: [{ file: "src/App.java", originalContent: "old\n", newContent: "token ghp_" + "a".repeat(36) + "\n", isNew: false }] });
    const result = await deliver(env.config, makeDeps(env.worktreePath), bad);
    assert.equal(result.status, "unverified");
    assert.ok(Array.isArray(result.verification.security));
  } finally { env.cleanup(); }
});

test("resume: a pushed branch is not pushed again, an existing pull request is reused, a delivered one is skipped", async () => {
  const env = setup();
  try {
    // First run dies at pull request creation, after the branch was pushed.
    const first = makeDeps(env.worktreePath, { createPullRequest: async () => { throw new Error("gh unavailable"); } });
    assert.equal((await deliver(env.config, first)).status, "failed");
    assert.equal(first.calls.push, 1);

    // The resumed run creates only the pull request.
    const second = makeDeps(env.worktreePath);
    const resumed = await deliver(env.config, second);
    assert.equal(resumed.status, "success");
    assert.equal(second.calls.push + second.calls.commit + second.calls.tests + second.calls.rescan, 0);
    assert.equal(second.calls.pr, 1);

    // A third run does nothing at all.
    const third = makeDeps(env.worktreePath);
    assert.equal((await deliver(env.config, third)).status, "already_delivered");
    assert.equal(third.calls.pr + third.calls.push + third.calls.cleanup, 0);

    // An interrupted run that never pushed redoes the local work, and reuses a pull request that exists.
    rmSync(join(env.config.stateDir, "epochs"), { recursive: true, force: true });
    const fourth = makeDeps(env.worktreePath, { findPullRequest: async () => ({ url: "https://github.com/me/petclinic/pull/9", number: 9, state: "OPEN" }) });
    writeFileSync(join(env.worktreePath, "src", "App.java"), "old\n");
    const reused = await deliver(env.config, fourth);
    assert.equal(reused.pr.number, 9);
    assert.equal(fourth.calls.pr, 0);
  } finally { env.cleanup(); }
});

test("delivery refuses to run against NightOwl's own repository", async () => {
  const env = setup();
  try {
    const result = await deliver(env.config, makeDeps(env.worktreePath), proposal({ targetRepo: "me/nightowl-ai" }));
    assert.equal(result.status, "failed");
    assert.match(result.error, /TARGET_IS_SELF/);
  } finally { env.cleanup(); }
});

test("proposeIssue saves a validated candidate and cleans its worktree", async () => {
  const env = setup();
  try {
    const calls = { cleanup: 0 };
    const result = await proposeIssue(env.config, { issue: ISSUE, reason: "safe", epoch: "n1", gateStatus: "OK" }, {
      setupWorktree: async () => ({ worktreePath: env.worktreePath, branchName: "fix/sonarqube-AX-1", mainCheckout: "m" }),
      cleanupWorktree: async () => { calls.cleanup += 1; },
      captureBaseline: async () => ({ baseline: BASELINE, error: null }),
      generateChanges: async () => ({ files: [{ file: "src/App.java", originalContent: "old\n", newContent: "new\n", isNew: false }], rejected: [] })
    });
    assert.equal(result.status, "proposed");
    const candidate = readJson(candidateFile(env.config, "n1", "AX-1"));
    assert.equal(candidate.files.length, 1);
    assert.equal(candidate.targetRepo, "me/petclinic");
    assert.deepEqual(candidate.baseline.totalIssues, 3);
    assert.equal(calls.cleanup, 1);
    assert.equal(readFileSync(join(env.worktreePath, "src", "App.java"), "utf8"), "old\n", "the proposal step applies nothing");
  } finally { env.cleanup(); }
});

test("proposeIssue: Tirion failure, empty output, a missing or own target and a missing command all yield no proposal", async () => {
  const env = setup();
  try {
    const base = { setupWorktree: async () => ({ worktreePath: env.worktreePath, branchName: "b", mainCheckout: "m" }), cleanupWorktree: async () => {}, captureBaseline: async () => ({ baseline: BASELINE }) };
    const run = (config, generateChanges) => proposeIssue(config, { issue: ISSUE, reason: "r", epoch: "n1", gateStatus: "OK" }, { ...base, generateChanges });
    const failed = await run(env.config, async () => { throw new TirionError("TIRION_FAILED", "Tirion exited with code 1"); });
    assert.deepEqual([failed.status, failed.code], ["failed", "TIRION_FAILED"]);
    assert.equal((await run(env.config, async () => ({ files: [], rejected: [] }))).status, "no_changes");
    assert.equal(readJson(candidateFile(env.config, "n1", "AX-1")).files.length, 0);

    const noTarget = setup({ TARGET_REPO: "", GITHUB_REPO: "", TARGET_REPOSITORY_URL: "" });
    assert.equal((await run(noTarget.config, async () => assert.fail("must not run"))).code, "CONFIG_MISSING");
    noTarget.cleanup();
    const own = setup({ TARGET_REPO: "me/nightowl-ai" });
    assert.equal((await run(own.config, async () => assert.fail("must not run"))).code, "TARGET_IS_SELF");
    own.cleanup();
    const noCommand = setup({ TIRION_COMMAND: "" });
    assert.equal((await run(noCommand.config, async () => assert.fail("must not run"))).code, "CONFIG_MISSING");
    noCommand.cleanup();
    assert.ok(existsSync(candidateFile(env.config, "n1", "AX-1")));
  } finally { env.cleanup(); }
});
