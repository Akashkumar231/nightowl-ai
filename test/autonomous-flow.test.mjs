import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runAutonomous } from "../src/autonomous.mjs";
import { loadConfig } from "../src/config.mjs";
import { readJson } from "../src/files.mjs";
import { OUTCOMES, proposalDir, sessionDirFor, validateProposalDir } from "../src/proposals.mjs";
import { executeSession } from "../src/remediation-session.mjs";

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "sonar-sample.json");

test("run-on-start analysis ends with one clear outcome and feeds the execution stage", async () => {
  const root = mkdtempSync(join(tmpdir(), "nightowl-flow-"));
  try {
    const config = loadConfig(
      {
        STATE_DIR: join(root, "state"),
        RUNS_DIR: join(root, "runs"),
        HANDOFF_DIR: join(root, "handoffs"),
        SONAR_FIXTURE: FIXTURE,
        NIGHT_SHIFT_RUN_ON_START: "true",
        TIRION_COMMAND: "tirion"
      },
      root
    );
    assert.equal(config.nightShiftRunOnStart, true);

    const result = await runAutonomous(config);
    assert.equal(result.success, true);
    assert.equal(result.reason, "run_on_start_completed");
    assert.equal(result.succeeded, 1, "a fresh session must run a night instead of idling");
    assert.ok([OUTCOMES.PROPOSALS_READY, OUTCOMES.NO_PROPOSALS].includes(result.outcome));

    const sessionDir = sessionDirFor(config, result.sessionId);
    assert.equal(readJson(join(sessionDir, "meta.json")).outcome, result.outcome);
    assert.ok(existsSync(join(sessionDir, "morning-report.json")));
    const analyzed = readJson(join(sessionDir, "morning-report.json"));
    assert.ok(analyzed.sonarQube.issues.total > 0, "report must carry the scanned issue count");
    assert.ok(analyzed.sonarQube.issues.candidates >= result.proposalCount);
    assert.equal(analyzed.approvals.total, result.proposalCount);

    const dir = proposalDir(config);
    const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.startsWith(result.sessionId)) : [];
    assert.equal(files.length, result.proposalCount);

    if (result.outcome === OUTCOMES.PROPOSALS_READY) {
      assert.equal(validateProposalDir(dir, result.sessionId).ok, true);
      const executed = await executeSession(config, result.sessionId, {
        githubContext: { actor: "reviewer", runId: "1", environment: "nightowl-remediation-approval" },
        handOffImpl: async (picks) => picks.map((pick) => ({ key: pick.issue.key, status: "handed_off" }))
      });
      assert.equal(executed.outcome, OUTCOMES.EXECUTED);
    } else {
      assert.equal(files.length, 0);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("without run-on-start a session whose slot is not due ends as NO_PROPOSALS", async () => {
  const root = mkdtempSync(join(tmpdir(), "nightowl-flow-"));
  try {
    const config = loadConfig(
      { STATE_DIR: join(root, "state"), RUNS_DIR: join(root, "runs"), HANDOFF_DIR: join(root, "handoffs"), SONAR_FIXTURE: FIXTURE },
      root
    );
    const result = await runAutonomous({ ...config, nightShiftDurationMinutes: 0.001 });
    assert.equal(result.success, true);
    assert.equal(result.outcome, OUTCOMES.NO_PROPOSALS);
    assert.equal(result.proposalCount, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
