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
  validateProposalDir
} from "../src/proposals.mjs";
import { executeSession } from "../src/remediation-session.mjs";

const SESSION = "auto-20261222T141238Z-9088eb5f";
const ISSUE = { key: "AX-1", rule: "js:S1", severity: "MINOR", type: "CODE_SMELL", effort: "5min", component: "a.js", message: "m" };
const CTX = { actor: "reviewer", runId: "42", environment: "nightowl-remediation-approval" };

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "nightowl-proposals-"));
  const config = loadConfig(
    { STATE_DIR: join(root, "state"), RUNS_DIR: join(root, "runs"), HANDOFF_DIR: join(root, "handoffs"), TIRION_COMMAND: "tirion" },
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

function seedAccepted(config, epoch, issues = [ISSUE]) {
  writeJsonAtomic(acceptedFile(config, epoch), {
    epoch,
    gateStatus: "OK",
    accepted: issues.map((issue) => ({ issue, reason: "safe" }))
  });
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
    writeJsonAtomic(join(dir, `${SESSION}-AX-1.json`), { sessionId: SESSION, issue: ISSUE, brief: "x", proposedDiff: { diffFingerprint: "bad" } });
    assert.match(validateProposalDir(dir, SESSION).message, /fingerprint mismatch/);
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
    const handOffImpl = async (picks) => {
      calls.push(picks.map((pick) => pick.issue.key));
      return picks.map((pick) => ({ key: pick.issue.key, status: "handed_off" }));
    };
    const result = await executeSession(config, SESSION, { githubContext: CTX, handOffImpl });
    assert.equal(result.outcome, OUTCOMES.EXECUTED);
    assert.deepEqual(calls, [["AX-1"]]);
    const meta = readJson(join(sessionDirFor(config, SESSION), "meta.json"));
    assert.equal(meta.status, "finished");
    assert.equal(readJson(join(sessionDirFor(config, SESSION), "morning-report.json")).session.outcome, OUTCOMES.EXECUTED);

    const again = await executeSession(config, SESSION, { githubContext: CTX, handOffImpl });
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
      handOffImpl: async () => {
        called = true;
        return [];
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
    const denied = await executeSession(config, SESSION, { githubContext: { actor: "x" }, handOffImpl: noop });
    assert.equal(denied.outcome, OUTCOMES.APPROVAL_NOT_GRANTED);
    const missing = await executeSession(config, "", { githubContext: CTX, handOffImpl: noop });
    assert.equal(missing.outcome, OUTCOMES.SESSION_ID_MISSING);
  } finally {
    cleanup();
  }
});

test("execution fails with CONFIG_MISSING when TIRION_COMMAND is not configured", async () => {
  const { config, cleanup } = prepared();
  try {
    const unconfigured = { ...config, tirion: { command: undefined, args: ["{brief}"] } };
    let called = false;
    const noop = async () => {
      called = true;
      return [];
    };
    const result = await executeSession(unconfigured, SESSION, { githubContext: CTX, handOffImpl: noop, remediateImpl: noop });
    assert.equal(result.outcome, OUTCOMES.CONFIG_MISSING);
    assert.equal(result.ok, false);
    assert.match(result.message, /CONFIG_MISSING: TIRION_COMMAND is not configured/);
    assert.equal(called, false);
    const meta = readJson(join(sessionDirFor(config, SESSION), "meta.json"));
    assert.equal(meta.status, "failed");
    assert.equal(meta.outcome, OUTCOMES.CONFIG_MISSING);
  } finally {
    cleanup();
  }
});

test("cli execute exits non-zero with CONFIG_MISSING instead of reporting EXECUTED", async () => {
  const { config, cleanup } = prepared();
  try {
    const unconfigured = { ...config, tirion: { command: undefined, args: ["{brief}"] }, env: { GITHUB_ACTOR: "reviewer", GITHUB_RUN_ID: "7", NIGHTOWL_APPROVAL_ENVIRONMENT: "nightowl-remediation-approval" } };
    const run = await quiet(() => main(["execute", "--session", SESSION], unconfigured));
    assert.equal(run.value, 1);
    assert.match(run.errors.join("\n"), /CONFIG_MISSING/);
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
    const handOffImpl = async (picks) => picks.map((pick) => ({ key: pick.issue.key, status: "handed_off" }));
    const result = await executeSession(config, SESSION, { githubContext: CTX, handOffImpl });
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
  } finally {
    cleanup();
  }
});

test("failed or throwing remediation is reported as EXECUTION_FAILED", async () => {
  const { config, cleanup } = prepared();
  try {
    const failed = await executeSession(config, SESSION, {
      githubContext: CTX,
      handOffImpl: async (picks) => picks.map((pick) => ({ key: pick.issue.key, status: "failed", error: "tirion crashed" }))
    });
    assert.equal(failed.outcome, OUTCOMES.EXECUTION_FAILED);
    assert.match(failed.message, /tirion crashed/);
    const thrown = await executeSession(config, SESSION, {
      githubContext: CTX,
      handOffImpl: async () => {
        throw new Error("disk full");
      }
    });
    assert.equal(thrown.outcome, OUTCOMES.EXECUTION_FAILED);
    assert.match(thrown.message, /disk full/);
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
