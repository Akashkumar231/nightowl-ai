import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runAutonomous } from "../src/autonomous.mjs";
import { loadConfig } from "../src/config.mjs";
import { readJson } from "../src/files.mjs";
import { OUTCOMES, proposalDir, sessionDirFor, validateProposalDir, writeCandidate } from "../src/proposals.mjs";
import { executeSession } from "../src/remediation-session.mjs";

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "sonar-sample.json");

/** Stands in for Tirion + the isolated worktree: saves the candidate a real proposal step would save. */
const propose = (config) => async (_config, { issue, reason, epoch }) => {
  writeCandidate(config, epoch, {
    issue,
    reason,
    files: [{ file: "src/a.js", originalContent: "old\n", newContent: "new\n", isNew: false }],
    targetRepo: "me/petclinic",
    baseline: null
  });
  return { key: issue.key, status: "proposed", files: 1 };
};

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
        TIRION_COMMAND: "tirion",
        TARGET_REPO: "me/petclinic",
        GITHUB_REPOSITORY: "me/nightowl-ai"
      },
      root
    );
    assert.equal(config.nightShiftRunOnStart, true);

    const result = await runAutonomous(config, { propose: propose(config) });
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
        verifyApproval: async () => ({
          ok: true,
          base: { verified: true, source: "github-actions-approvals-api", decision: "approved", reviewer: "reviewer", runId: "1", environment: "nightowl-remediation-approval" }
        }),
        deliver: async (_config, { proposal }) => ({ key: proposal.issue.key, status: "success", pr: { url: "https://github.com/me/petclinic/pull/1", number: 1, state: "DRAFT" } })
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
