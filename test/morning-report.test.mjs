import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { generateMorningReport, writeMorningReports, loadMorningReport } from "../src/morning-report.mjs";
import { loadConfig } from "../src/config.mjs";

process.env.NODE_NO_WARNINGS = "1";

let dir;
let config;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "nightowl-report-"));
  config = loadConfig(
    {
      STATE_DIR: join(dir, "state"),
      RUNS_DIR: join(dir, "runs"),
      HANDOFF_DIR: join(dir, "handoffs"),
      SONAR_URL: "http://sonar.test",
      SONAR_PROJECT_KEY: "demo_project",
      TARGET_REPOSITORY_URL: "https://github.com/test/repo.git"
    },
    dir
  );
});

after(() => rmSync(dir, { recursive: true, force: true }));

test("generateMorningReport creates basic report structure", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-1");
  const report = generateMorningReport(sessionDir, config);
  
  assert.ok(report.sessionId);
  assert.ok(report.generatedAt);
  assert.ok(report.session);
  assert.ok(report.sonarQube);
  assert.ok(report.remediation);
  assert.ok(report.verification);
  assert.ok(report.recovery);
});

test("generateMorningReport treats Quality Gate NONE as UNKNOWN", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-2");
  const report = generateMorningReport(sessionDir, config);
  
  assert.equal(report.sonarQube.qualityGate.status, "NONE");
});

test("writeMorningReports creates both JSON and markdown files", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-3");
  const report = generateMorningReport(sessionDir, config);
  
  const { jsonPath, mdPath } = writeMorningReports(sessionDir, report, config);
  
  assert.ok(jsonPath.endsWith("morning-report.json"));
  assert.ok(mdPath.endsWith("morning-report.md"));
  
  // Verify files are readable
  const jsonContent = readFileSync(jsonPath, "utf8");
  const mdContent = readFileSync(mdPath, "utf8");
  
  assert.ok(jsonContent.length > 0);
  assert.ok(mdContent.length > 0);
  
  // Verify JSON is valid
  const parsed = JSON.parse(jsonContent);
  assert.ok(parsed.sessionId);
});

test("loadMorningReport retrieves saved report", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-4");
  const report = generateMorningReport(sessionDir, config);
  
  writeMorningReports(sessionDir, report, config);
  
  const loaded = loadMorningReport(sessionDir);
  assert.equal(loaded.sessionId, report.sessionId);
  assert.equal(loaded.sonarQube.projectKey, config.sonar.projectKey);
});

test("morning report includes empty issue queue handling", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-5");
  const report = generateMorningReport(sessionDir, config);
  
  assert.equal(report.sonarQube.issues.total, 0);
  assert.equal(report.sonarQube.issues.candidates, 0);
  assert.equal(report.remediation.handedOff.length, 0);
});

test("morning report includes recovery information", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-6");
  const report = generateMorningReport(sessionDir, config);
  
  assert.ok(report.recovery.hasOwnProperty("wasResumed"));
  assert.ok(report.recovery.hasOwnProperty("resumedFromCheckpoint"));
  assert.ok(report.recovery.hasOwnProperty("checkpointPhase"));
});

test("markdown report includes Quality Gate status", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-7");
  const report = generateMorningReport(sessionDir, config);
  
  const { mdPath } = writeMorningReports(sessionDir, report, config);
  const mdContent = readFileSync(mdPath, "utf8");
  
  assert.ok(mdContent.includes("Quality Gate"));
  assert.ok(mdContent.includes("UNKNOWN (not configured)"));
});

test("markdown report formats duration correctly", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-8");
  const report = generateMorningReport(sessionDir, config);
  
  const { mdPath } = writeMorningReports(sessionDir, report, config);
  const mdContent = readFileSync(mdPath, "utf8");
  
  assert.ok(mdContent.includes("Duration"));
});

test("report handles missing optional fields gracefully", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-9");
  const report = generateMorningReport(sessionDir, config);
  
  // All fields should be present (never undefined)
  assert.ok(report.session.error === null || typeof report.session.error === "string");
  assert.ok(Array.isArray(report.remediation.handedOff));
  assert.ok(Array.isArray(report.remediation.rejectedBySafety));
});

test("json report is valid and parseable", () => {
  const sessionDir = join(config.stateDir, "epochs", "test-night-10");
  const report = generateMorningReport(sessionDir, config);
  
  const { jsonPath } = writeMorningReports(sessionDir, report, config);
  const jsonContent = readFileSync(jsonPath, "utf8");
  
  // Should not throw
  const parsed = JSON.parse(jsonContent);
  
  // Should be JSON serializable
  const serialized = JSON.stringify(parsed);
  assert.ok(serialized.length > 0);
});
