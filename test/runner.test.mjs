import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadConfig } from "../src/config.mjs";
import { runNight } from "../src/runner.mjs";

process.env.NODE_NO_WARNINGS = "1";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/sonar-sample.json", import.meta.url), "utf8"));
let dir;
let config;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "nightowl-runner-"));
  config = loadConfig(
    {
      STATE_DIR: join(dir, "state"),
      RUNS_DIR: join(dir, "runs"),
      HANDOFF_DIR: join(dir, "handoffs"),
      SONAR_URL: "http://sonar.test",
      SONAR_PROJECT_KEY: "demo"
    },
    dir
  );
});

after(() => rmSync(dir, { recursive: true, force: true }));

/** A fake SonarQube. The quality gate endpoint can be made to fail. */
function fakeSonar() {
  const state = { gateDown: false, calls: { issues: 0, gate: 0 } };
  const fetchImpl = async (url) => {
    const respond = (status, body) => ({ ok: status < 400, status, json: async () => body });
    if (url.pathname === "/api/issues/search") {
      state.calls.issues += 1;
      return respond(200, { issues: fixture.issues, paging: { total: fixture.issues.length } });
    }
    state.calls.gate += 1;
    if (state.gateDown) return respond(503, {});
    return respond(200, { projectStatus: { status: "OK", conditions: [] } });
  };
  return { state, fetchImpl };
}

test("a restarted process resumes from the last saved step and does not repeat finished steps", async () => {
  const sonar = fakeSonar();
  sonar.state.gateDown = true;

  const crashed = await runNight(config, "night-1", { fetchImpl: sonar.fetchImpl });
  assert.equal(crashed.status, "failed");
  assert.equal(sonar.state.calls.issues, 1);

  const saved = JSON.parse(readFileSync(join(config.stateDir, "epochs", "night-1", "checkpoint.json"), "utf8"));
  assert.equal(saved.checkpoint.phase, "failed");
  assert.ok(saved.checkpoint.completedNodeIds.includes("fetch_issues"));

  sonar.state.gateDown = false;
  const resumed = await runNight(config, "night-1", { fetchImpl: sonar.fetchImpl });
  assert.equal(resumed.status, "succeeded");
  assert.equal(resumed.resumed, true);
  assert.equal(sonar.state.calls.issues, 1, "issues were read once, not again after the restart");

  const handoffs = readdirSync(join(config.handoffDir, "night-1")).filter((name) => name.endsWith(".md"));
  assert.deepEqual(handoffs.sort(), ["AX-001.md", "AX-002.md", "AX-005.md"]);
  assert.ok(!handoffs.some((name) => name.startsWith("AX-003") || name.startsWith("AX-004")));
});

test("a finished night is not run again", async () => {
  const sonar = fakeSonar();
  const again = await runNight(config, "night-1", { fetchImpl: sonar.fetchImpl });
  assert.equal(again.status, "already_finished");
  assert.equal(sonar.state.calls.issues, 0);
});

test("every attempt writes a timestamped log of its steps in runs/", () => {
  const logs = readdirSync(config.runsDir).filter((name) => /^\d{8}T\d{6}Z-night-1\.log\.jsonl$/.test(name));
  assert.ok(logs.length >= 2);
  const lines = logs
    .flatMap((name) => readFileSync(join(config.runsDir, name), "utf8").trim().split("\n"))
    .map((line) => JSON.parse(line));
  for (const line of lines) assert.ok(!Number.isNaN(Date.parse(line.ts)));
  const steps = new Set(lines.map((line) => line.step));
  for (const step of ["fetch_issues", "gate", "triage", "handoff", "report", "night"]) assert.ok(steps.has(step), step);
  assert.ok(lines.some((line) => line.message === "resuming from saved checkpoint"));
});

test("a night is abandoned once its attempts are used up", async () => {
  const sonar = fakeSonar();
  sonar.state.gateDown = true;
  const limited = loadConfig({ ...config.env, STATE_DIR: join(dir, "state2"), MAX_ATTEMPTS: "1" }, dir);
  const first = await runNight(limited, "night-2", { fetchImpl: sonar.fetchImpl });
  assert.equal(first.status, "failed");
  const second = await runNight(limited, "night-2", { fetchImpl: sonar.fetchImpl });
  assert.equal(second.status, "abandoned");
  assert.ok(existsSync(second.logFile));
});
