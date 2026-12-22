import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.mjs";
import { loadConfig } from "../src/config.mjs";
import { readJson, writeJsonAtomic } from "../src/files.mjs";
import {
  OUTCOMES,
  acceptedFile,
  finalizeAnalysis,
  proposalDir,
  recordScan,
  sessionDirFor,
  writeCandidate,
  proposalFingerprint,
  validateProposalDir
} from "../src/proposals.mjs";
import { executeSession } from "../src/remediation-session.mjs";

const SESSION = "auto-20261222T141238Z-9088eb5f";
const ISSUE = { key: "AX-1", rule: "js:S1", severity: "MINOR", type: "CODE_SMELL", effort: "5min", component: "a.js", message: "m" };
const CTX = { actor: "reviewer", runId: "42", environment: "nightowl-remediation-approval" };
const FILES = [{ file: "src/a.js", originalContent: "old\n", newContent: "new\n", isNew: false }];

/** What verifyGitHubApproval returns once GitHub confirmed an approved Environment review. */
const approved = async () => ({
  ok: true,
  base: { verified: true, source: "github-actions-approvals-api", decision: "approved", reviewer: "reviewer", runId: "42", environment: "nightowl-remediation-approval" }
});
const refused = (code) => async () => ({ ok: false, code, message: `${code} for the test` });
const delivered = async (_config, { proposal }) => ({ key: proposal.issue.key, status: "success", pr: { url: "https://github.com/me/petclinic/pull/1", number: 1, state: "DRAFT" } });

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "nightowl-proposals-"));
  const config = loadConfig(
    { STATE_DIR: join(root, "state"), RUNS_DIR: join(root, "runs"), HANDOFF_DIR: join(root, "handoffs"), TIRION_COMMAND: "tirion", TARGET_REPO: "me/petclinic", GITHUB_REPOSITORY: "me/nightowl-ai" },
    root
  );
  return { root, config, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function nightState(epochs = [], failed = []) {
  return {
    startedAt: "2026-12-22T14:12:38.000Z",
    successfulNights: epochs.map((epoch) => ({ epoch, status: "succeeded" })),
    failedNights: failed
  };
}

function seedAccepted(config, epoch, issues = [ISSUE], candidates = true) {
  writeJsonAtomic(acceptedFile(config, epoch), {
    epoch,
    gateStatus: "OK",
    accepted: issues.map((issue) => ({ issue, reason: "safe" }))
  });
  if (candidates) {
    for (const issue of issues) writeCandidate(config, epoch, { issue, reason: "safe", files: FILES, targetRepo: "me/petclinic", baseline: null });
  }
}

async function quiet(fn) {
  const log = console.log;
  const error = console.error;
  const errors = [];
  console.log = () => {};
  console.error = (...args) => errors.push(args.join(" "));
  try {
    return { value: await fn(), errors };
  } finally {
    console.log = log;
    console.error = error;
  }
}

test("analysis with proposals writes proposal files, session state and a loadable report", () => {
  const { config, cleanup } = workspace();
  try {
    seedAccepted(config, "night-1");
    const result = finalizeAnalysis(config, { sessionId: SESSION, state: nightState(["night-1"]) });
    assert.equal(result.outcome, OUTCOMES.PROPOSALS_READY);
    assert.equal(result.proposalCount, 1);
    assert.equal(validateProposalDir(proposalDir(config), SESSION).ok, true);
    const meta = readJson(join(sessionDirFor(config, SESSION), "meta.json"));
    assert.equal(meta.outcome, OUTCOMES.PROPOSALS_READY);
    assert.ok(existsSync(join(sessionDirFor(config, SESSION), "morning-report.json")));
  } finally {
    cleanup();
  }
});

test("analysis with zero proposals reports NO_PROPOSALS and writes no proposal files", () => {
  const { config, cleanup } = workspace();
  try {
    const result = finalizeAnalysis(config, { sessionId: SESSION, state: nightState([]) });
    assert.equal(result.outcome, OUTCOMES.NO_PROPOSALS);
    assert.equal(result.proposalCount, 0);
    assert.equal(existsSync(proposalDir(config)), false);
    assert.equal(readJson(join(sessionDirFor(config, SESSION), "meta.json")).outcome, OUTCOMES.NO_PROPOSALS);
  } finally {
    cleanup();
  }
});

test("analysis where every night failed reports ANALYSIS_FAILED", () => {
  const { config, cleanup } = workspace();
  try {
    const state = nightState([], [{ epoch: "night-1", status: "failed", error: "boom" }]);
    const result = finalizeAnalysis(config, { sessionId: SESSION, state });
    assert.equal(result.outcome, OUTCOMES.ANALYSIS_FAILED);
    assert.equal(readJson(join(sessionDirFor(config, SESSION), "meta.json")).error, "boom");
  } finally {
    cleanup();
  }
});

test("validateProposalDir gives a specific diagnostic for each failure", () => {
  const { config, cleanup } = workspace();
  try {
    const dir = proposalDir(config);
    assert.equal(validateProposalDir(dir, "").code, "SESSION_ID_MISSING");
    assert.equal(validateProposalDir(dir, SESSION).code, "PROPOSAL_DIR_MISSING");
    mkdirSync(dir, { recursive: true });
    assert.equal(validateProposalDir(dir, SESSION).code, "PROPOSAL_DIR_EMPTY");
    writeFileSync(join(dir, "manifest.json"), "{}");
    assert.equal(validateProposalDir(dir, SESSION).code, "PROPOSAL_DIR_EMPTY");
    writeFileSync(join(dir, `${SESSION}-AX-1.json`), "{not json");
    assert.equal(validateProposalDir(dir, SESSION).code, "PROPOSAL_INVALID");
    writeJsonAtomic(join(dir, `${SESSION}-AX-1.json`), { sessionId: SESSION, issue: ISSUE, brief: "x", files: [], proposedDiff: { diffFingerprint: "bad" } });
    assert.match(validateProposalDir(dir, SESSION).message, /EMPTY_PROPOSAL/);
    writeJsonAtomic(join(dir, `${SESSION}-AX-1.json`), { sessionId: SESSION, issue: ISSUE, brief: "x", files: FILES, proposedDiff: { diffFingerprint: "bad" } });
    assert.match(validateProposalDir(dir, SESSION).message, /fingerprint mismatch/);
    writeJsonAtomic(join(dir, `${SESSION}-AX-1.json`), { sessionId: SESSION, issue: ISSUE, brief: "x", files: FILES, proposedDiff: { diffFingerprint: proposalFingerprint({ brief: "x", files: FILES }) } });
    assert.equal(validateProposalDir(dir, SESSION).ok, true);
  } finally {
    cleanup();
  }
});

function prepared() {
  const ws = workspace();
  seedAccepted(ws.config, "night-1");
  finalizeAnalysis(ws.config, { sessionId: SESSION, state: nightState(["night-1"]) });
  return ws;
}

test("approved execution runs the proposals of the session once and records EXECUTED", async () => {
  const { config, cleanup } = prepared();
  try {
    const calls = [];
    const deliver = async (_config, { proposal, evidence }) => {
      calls.push([proposal.issue.key, evidence.fingerprint]);
      return delivered(_config, { proposal });
    };
    const result = await executeSession(config, SESSION, { githubContext: CTX, verifyApproval: approved, deliver });
    assert.equal(result.outcome, OUTCOMES.EXECUTED);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "AX-1");
    assert.match(calls[0][1], /^[0-9a-f]{64}$/, "the approval evidence is bound to the proposal's fingerprint");
    const meta = readJson(join(sessionDirFor(config, SESSION), "meta.json"));
    assert.equal(meta.status, "finished");
    assert.equal(readJson(join(sessionDirFor(config, SESSION), "morning-report.json")).session.outcome, OUTCOMES.EXECUTED);

    const again = await executeSession(config, SESSION, { githubContext: CTX, verifyApproval: approved, deliver });
    assert.equal(again.outcome, OUTCOMES.ALREADY_COMPLETED);
    assert.equal(calls.length, 1);
  } finally {
    cleanup();
  }
});

test("execution is skipped when the proposal artifact is missing", async () => {
  const { config, cleanup } = workspace();
  try {
    let called = false;
    const result = await executeSession(config, SESSION, {
      githubContext: CTX,
      verifyApproval: approved,
      deliver: async () => {
        called = true;
        return {};
      }
    });
    assert.equal(result.outcome, OUTCOMES.ARTIFACT_MISSING);
    assert.equal(result.ok, false);
    assert.equal(called, false);
    assert.equal(readJson(join(sessionDirFor(config, SESSION), "meta.json")).outcome, OUTCOMES.ARTIFACT_MISSING);
  } finally {
    cleanup();
  }
});

test("execution is blocked without an approval context and without a session id", async () => {
  const { config, cleanup } = prepared();
  try {
    const noop = async () => assert.fail("must not execute");
    // The real verifier: an incomplete approval context is never an approval.
    const denied = await executeSession(config, SESSION, { githubContext: { actor: "x" }, deliver: noop });
    assert.equal(denied.outcome, OUTCOMES.APPROVAL_NOT_GRANTED);
    const notGranted = await executeSession(config, SESSION, { githubContext: CTX, verifyApproval: refused("APPROVAL_NOT_GRANTED"), deliver: noop });
    assert.equal(notGranted.outcome, OUTCOMES.APPROVAL_NOT_GRANTED);
    // An unreachable approvals API is unverified, never a rejection.
    const unverified = await executeSession(config, SESSION, { githubContext: CTX, verifyApproval: refused("APPROVAL_UNVERIFIED"), deliver: noop });
    assert.equal(unverified.outcome, OUTCOMES.APPROVAL_UNVERIFIED);
    const rejected = await executeSession(config, SESSION, { githubContext: CTX, verifyApproval: refused("APPROVAL_REJECTED"), deliver: noop });
    assert.equal(rejected.outcome, OUTCOMES.APPROVAL_REJECTED);
    const missing = await executeSession(config, "", { githubContext: CTX, verifyApproval: approved, deliver: noop });
    assert.equal(missing.outcome, OUTCOMES.SESSION_ID_MISSING);
    const invalid = await executeSession(config, "../etc", { githubContext: CTX, verifyApproval: approved, deliver: noop });
    assert.equal(invalid.outcome, OUTCOMES.SESSION_ID_INVALID);
  } finally {
    cleanup();
  }
});

test("execution fails with CONFIG_MISSING when no target repository is configured, and refuses NightOwl's own", async () => {
  const { config, cleanup } = prepared();
  try {
    const unconfigured = { ...config, target: { repo: undefined } };
    let called = false;
    const noop = async () => {
      called = true;
      return {};
    };
    const result = await executeSession(unconfigured, SESSION, { githubContext: CTX, verifyApproval: approved, deliver: noop });
    assert.equal(result.outcome, OUTCOMES.CONFIG_MISSING);
    assert.equal(result.ok, false);
    assert.match(result.message, /CONFIG_MISSING/);
    const own = await executeSession({ ...config, target: { repo: "me/nightowl-ai" } }, SESSION, { githubContext: CTX, verifyApproval: approved, deliver: noop });
    assert.equal(own.outcome, OUTCOMES.CONFIG_MISSING);
    assert.match(own.message, /TARGET_IS_SELF/);
    assert.equal(called, false);
    const meta = readJson(join(sessionDirFor(config, SESSION), "meta.json"));
    assert.equal(meta.status, "failed");
    assert.equal(meta.outcome, OUTCOMES.CONFIG_MISSING);
  } finally {
    cleanup();
  }
});

test("cli execute exits non-zero when the approval cannot be verified instead of reporting EXECUTED", async () => {
  const { config, cleanup } = prepared();
  try {
    // A workflow actor and run id without a token to read the approval back: never enough.
    const unverifiable = { ...config, env: { GITHUB_ACTOR: "reviewer", GITHUB_RUN_ID: "7", NIGHTOWL_APPROVAL_ENVIRONMENT: "nightowl-remediation-approval" } };
    const run = await quiet(() => main(["execute", "--session", SESSION], unverifiable));
    assert.equal(run.value, 1);
    assert.match(run.errors.join("\n"), /APPROVAL_UNVERIFIED/);
  } finally {
    cleanup();
  }
});

test("morning report counts match the session: scan figures, proposals and approvals", async () => {
  const { config, cleanup } = workspace();
  try {
    const second = { ...ISSUE, key: "AX-2" };
    recordScan(config, "night-1", { totalOpen: 53, candidateCount: 2, gateStatus: "NONE" });
    seedAccepted(config, "night-1", [ISSUE, second]);
    finalizeAnalysis(config, { sessionId: SESSION, state: nightState(["night-1"]) });
    const dir = sessionDirFor(config, SESSION);

    const analyzed = readJson(join(dir, "morning-report.json"));
    assert.equal(analyzed.sonarQube.issues.total, 53);
    assert.equal(analyzed.sonarQube.issues.candidates, 2);
    assert.equal(analyzed.session.proposalCount, 2);
    assert.equal(analyzed.approvals.total, 2);
    assert.equal(analyzed.approvals.pending, 2);
    assert.equal(analyzed.approvals.approved, 0);

    // The execute job starts with no analysis state: only the downloaded proposal files carry the figures.
    rmSync(dir, { recursive: true, force: true });
    const result = await executeSession(config, SESSION, { githubContext: CTX, verifyApproval: approved, deliver: delivered });
    assert.equal(result.outcome, OUTCOMES.EXECUTED);

    const executed = readJson(join(dir, "morning-report.json"));
    assert.equal(executed.sonarQube.issues.total, 53);
    assert.equal(executed.sonarQube.issues.candidates, 2);
    assert.equal(executed.session.proposalCount, 2);
    assert.equal(executed.approvals.total, 2);
    assert.equal(executed.approvals.approved, 2);
    assert.equal(executed.approvals.pending, 0);
    assert.equal(executed.approvals.details.approved[0].reviewer, "reviewer");
    assert.deepEqual(executed.remediation.handedOff.sort(), ["AX-1", "AX-2"]);
    assert.deepEqual(executed.verification.passed.sort(), ["AX-1", "AX-2"]);
    assert.equal(executed.github.pullRequests.length, 2);
  } finally {
    cleanup();
  }
});

test("failed or throwing remediation is reported as EXECUTION_FAILED", async () => {
  const { config, cleanup } = prepared();
  try {
    const failed = await executeSession(config, SESSION, {
      githubContext: CTX,
      verifyApproval: approved,
      deliver: async (_config, { proposal }) => ({ key: proposal.issue.key, status: "failed", error: "tests crashed" })
    });
    assert.equal(failed.outcome, OUTCOMES.EXECUTION_FAILED);
    assert.match(failed.message, /tests crashed/);
    const thrown = await executeSession(config, SESSION, {
      githubContext: CTX,
      verifyApproval: approved,
      deliver: async () => {
        throw new Error("disk full");
      }
    });
    assert.equal(thrown.outcome, OUTCOMES.EXECUTION_FAILED);
    assert.match(thrown.message, /disk full/);
    // A fix that did not pass verification is not a success and opens no pull request.
    const unverified = await executeSession(config, SESSION, {
      githubContext: CTX,
      verifyApproval: approved,
      deliver: async (_config, { proposal }) => ({ key: proposal.issue.key, status: "unverified", verification: { tests: "failed" } })
    });
    assert.equal(unverified.outcome, OUTCOMES.EXECUTION_UNVERIFIED);
    assert.equal(unverified.ok, false);
  } finally {
    cleanup();
  }
});

test("cli report names the missing report instead of printing undefined", async () => {
  const { config, cleanup } = workspace();
  try {
    const { value, errors } = await quiet(() => main(["report", "--session", SESSION], config));
    assert.equal(value, 1);
    assert.match(errors.join("\n"), /REPORT_MISSING/);
  } finally {
    cleanup();
  }
});

test("cli check-proposals and execute fail clearly when the artifact is missing", async () => {
  const { config, cleanup } = workspace();
  try {
    const check = await quiet(() => main(["check-proposals", "--session", SESSION], config));
    assert.equal(check.value, 1);
    assert.match(check.errors.join("\n"), /PROPOSAL_DIR_MISSING/);
    const run = await quiet(() => main(["execute", "--session", SESSION], config));
    assert.equal(run.value, 1);
    assert.match(run.errors.join("\n"), /ARTIFACT_MISSING/);
    assert.equal(readdirSync(sessionDirFor(config, SESSION)).includes("morning-report.json"), true);
  } finally {
    cleanup();
  }
});
