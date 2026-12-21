import test from "node:test";
import assert from "node:assert/strict";
import { captureBaseline, validateBaselineCapture, compareWithBaseline } from "../../src/services/baseline-capture.mjs";

test("captureBaseline records current issue state", async () => {
  const mockFetch = async (url) => {
    if (url.toString().includes("/api/issues/search")) {
      return new Response(JSON.stringify({
        issues: [
          { key: "AX-001", severity: "BLOCKER", type: "CODE_SMELL" },
          { key: "AX-002", severity: "CRITICAL", type: "CODE_SMELL" },
          { key: "AX-003", severity: "MAJOR", type: "CODE_SMELL" },
          { key: "AX-004", severity: "MINOR", type: "CODE_SMELL" },
          { key: "AX-005", severity: "INFO", type: "BUG" }
        ],
        paging: { total: 5 }
      }));
    }
    if (url.toString().includes("/api/qualitygates/project_status")) {
      return new Response(JSON.stringify({
        projectStatus: { status: "OK", conditions: [] }
      }));
    }
    return new Response(JSON.stringify({}));
  };

  const config = {
    sonar: {
      url: "http://sonar.test",
      token: "test-token",
      projectKey: "my-project"
    }
  };

  const result = await captureBaseline(config, "AX-001", mockFetch);

  assert.equal(result.issueKey, "AX-001");
  assert.equal(result.baseline.totalIssues, 5);
  assert.equal(result.baseline.codeSmells, 4);
  assert.equal(result.baseline.severityCounts.BLOCKER, 1);
  assert.equal(result.baseline.severityCounts.CRITICAL, 1);
  assert.equal(result.baseline.severityCounts.MAJOR, 1);
  assert.equal(result.baseline.severityCounts.MINOR, 1);
  assert.equal(result.baseline.severityCounts.INFO, 1);
  assert.equal(result.baseline.gateStatus, "OK");
  assert.equal(result.baseline.targetIssueFound, true);
  assert.equal(result.baseline.targetIssueSeverity, "BLOCKER");
  assert.equal(result.error, null);
});

test("captureBaseline returns error when SonarQube not configured", async () => {
  const config = { sonar: {} };

  const result = await captureBaseline(config, "AX-001");

  assert.equal(result.baseline, null);
  assert.match(result.error, /not configured/);
});

test("captureBaseline handles SonarQube API errors", async () => {
  const mockFetch = async () => new Response("", { status: 500 });

  const config = {
    sonar: {
      url: "http://sonar.test",
      token: "test-token",
      projectKey: "my-project"
    }
  };

  const result = await captureBaseline(config, "AX-001", mockFetch);

  assert.equal(result.baseline, null);
  assert(result.error);
});

test("validateBaselineCapture fails when issue not found", () => {
  const captureResult = {
    issueKey: "AX-001",
    baseline: {
      targetIssueFound: false
    },
    error: null
  };

  const validation = validateBaselineCapture(captureResult);

  assert.equal(validation.valid, false);
  assert.match(validation.reason, /not found/);
});

test("validateBaselineCapture fails when capture had error", () => {
  const captureResult = {
    issueKey: "AX-001",
    baseline: null,
    error: "API error"
  };

  const validation = validateBaselineCapture(captureResult);

  assert.equal(validation.valid, false);
  assert.match(validation.reason, /failed/);
});

test("validateBaselineCapture passes when issue found", () => {
  const captureResult = {
    issueKey: "AX-001",
    baseline: {
      targetIssueFound: true,
      targetIssueSeverity: "MINOR"
    },
    error: null
  };

  const validation = validateBaselineCapture(captureResult);

  assert.equal(validation.valid, true);
  assert.equal(validation.reason, null);
});

test("compareWithBaseline detects no new issues when resolved", () => {
  const baseline = {
    totalIssues: 10,
    severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
  };

  const postFixIssues = [
    { severity: "CRITICAL" },
    { severity: "MAJOR" },
    { severity: "MAJOR" },
    { severity: "MAJOR" },
    { severity: "MINOR" },
    { severity: "MINOR" },
    { severity: "MINOR" },
    { severity: "INFO" },
    { severity: "INFO" }
  ];

  const result = compareWithBaseline(baseline, postFixIssues);

  assert.equal(result.hasNewIssues, false);
  assert.equal(result.hasNewCritical, false);
  assert.equal(result.newTotal, 0);
});

test("compareWithBaseline detects new issues", () => {
  const baseline = {
    totalIssues: 10,
    severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
  };

  const postFixIssues = [
    { severity: "CRITICAL" },
    { severity: "CRITICAL" }, // Extra CRITICAL
    { severity: "MAJOR" },
    { severity: "MAJOR" },
    { severity: "MAJOR" },
    { severity: "MINOR" },
    { severity: "MINOR" },
    { severity: "MINOR" },
    { severity: "INFO" },
    { severity: "INFO" },
    { severity: "MAJOR" } // Extra MAJOR
  ];

  const result = compareWithBaseline(baseline, postFixIssues);

  assert.equal(result.hasNewIssues, true);
  assert.equal(result.hasNewCritical, true);
  assert.equal(result.newCriticals, 1);
  assert.equal(result.newTotal, 1);
});

test("compareWithBaseline detects new blockers", () => {
  const baseline = {
    totalIssues: 10,
    severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
  };

  const postFixIssues = [
    { severity: "BLOCKER" },
    { severity: "CRITICAL" },
    { severity: "MAJOR" },
    { severity: "MAJOR" },
    { severity: "MAJOR" },
    { severity: "MINOR" },
    { severity: "MINOR" },
    { severity: "MINOR" },
    { severity: "INFO" },
    { severity: "INFO" }
  ];

  const result = compareWithBaseline(baseline, postFixIssues);

  assert.equal(result.hasNewCritical, true);
  assert.equal(result.newBlockers, 1);
});

test("compareWithBaseline handles no baseline", () => {
  const result = compareWithBaseline(null, []);

  assert.equal(result.hasNewIssues, false);
  assert.equal(result.hasNewCritical, false);
});
