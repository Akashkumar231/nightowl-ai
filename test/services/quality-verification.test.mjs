import test from "node:test";
import assert from "node:assert/strict";
import {
  verifyRemediationComplete,
  initializeVerification,
  recordVerificationStatus,
  shouldAcceptRemediation,
  decideRetryable,
  VERIFICATION_STATUS
} from "../../src/services/quality-verification.mjs";

test("initializeVerification captures baseline before remediation", async () => {
  const mockFetch = async (url) => {
    // Mock fixture response
    if (url.toString().includes("/api/issues/search")) {
      return new Response(JSON.stringify({
        issues: [
          { key: "AX-001", severity: "MINOR", type: "CODE_SMELL" },
          { key: "AX-002", severity: "MAJOR", type: "CODE_SMELL" }
        ],
        paging: { total: 2 }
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

  const result = await initializeVerification(config, "AX-001", "night-1", mockFetch);

  assert.equal(result.issueKey, "AX-001");
  assert.equal(result.epoch, "night-1");
  assert.equal(result.validated, true);
  assert.equal(result.baseline.baseline.totalIssues, 2);
  assert.equal(result.baseline.baseline.codeSmells, 2);
});

test("initializeVerification fails when target issue not found", async () => {
  const mockFetch = async (url) => {
    if (url.toString().includes("/api/issues/search")) {
      return new Response(JSON.stringify({
        issues: [{ key: "AX-999", severity: "MINOR", type: "CODE_SMELL" }],
        paging: { total: 1 }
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

  const result = await initializeVerification(config, "AX-001", "night-1", mockFetch);

  assert.equal(result.validated, false);
  assert.match(result.validationError, /not found/);
});

test("verifyRemediationComplete passes when issue resolved and no new issues", async () => {
  const baseline = {
    baseline: {
      totalIssues: 10,
      codeSmells: 8,
      severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
    }
  };

  const remediationContext = {
    issueKey: "AX-001",
    epoch: "night-1",
    baseline,
    gateStatus: "OK",
    testResults: { passed: true },
    buildResults: { passed: true },
    currentIssues: [
      { key: "AX-002", severity: "CRITICAL", type: "CODE_SMELL" },
      { key: "AX-003", severity: "MAJOR", type: "CODE_SMELL" },
      { key: "AX-004", severity: "MAJOR", type: "CODE_SMELL" },
      { key: "AX-005", severity: "MINOR", type: "CODE_SMELL" },
      { key: "AX-006", severity: "MINOR", type: "CODE_SMELL" },
      { key: "AX-007", severity: "MINOR", type: "CODE_SMELL" },
      { key: "AX-008", severity: "MINOR", type: "CODE_SMELL" },
      { key: "AX-009", severity: "INFO", type: "CODE_SMELL" },
      { key: "AX-010", severity: "INFO", type: "CODE_SMELL" }
    ]
  };

  const result = await verifyRemediationComplete({}, remediationContext);

  assert.equal(result.verified, true);
  assert.equal(result.status, VERIFICATION_STATUS.PASSED);
  assert.equal(result.issues.length, 0);
});

test("verifyRemediationComplete fails when issue not resolved", async () => {
  const baseline = {
    baseline: {
      totalIssues: 10,
      codeSmells: 8,
      severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
    }
  };

  const remediationContext = {
    issueKey: "AX-001",
    epoch: "night-1",
    baseline,
    gateStatus: "OK",
    testResults: { passed: true },
    buildResults: { passed: true },
    currentIssues: [
      { key: "AX-001", severity: "MINOR", type: "CODE_SMELL" }, // Issue still present!
      { key: "AX-002", severity: "MINOR", type: "CODE_SMELL" }
    ]
  };

  const result = await verifyRemediationComplete({}, remediationContext);

  assert.equal(result.verified, false);
  assert.equal(result.status, VERIFICATION_STATUS.ISSUE_NOT_RESOLVED);
  assert.match(result.issues[0], /not resolved/);
});

test("verifyRemediationComplete fails when new critical issues introduced", async () => {
  const baseline = {
    baseline: {
      totalIssues: 10,
      codeSmells: 8,
      severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
    }
  };

  const remediationContext = {
    issueKey: "AX-001",
    epoch: "night-1",
    baseline,
    gateStatus: "OK",
    testResults: { passed: true },
    buildResults: { passed: true },
    currentIssues: [
      { key: "AX-002", severity: "CRITICAL", type: "CODE_SMELL" },
      { key: "AX-003", severity: "CRITICAL", type: "CODE_SMELL" }, // New CRITICAL
      { key: "AX-004", severity: "MAJOR", type: "CODE_SMELL" }
    ]
  };

  const result = await verifyRemediationComplete({}, remediationContext);

  assert.equal(result.verified, false);
  assert.equal(result.status, VERIFICATION_STATUS.NEW_CRITICAL_ISSUES);
  assert.match(result.issues[0], /new CRITICAL/);
});

test("verifyRemediationComplete fails when tests fail", async () => {
  const baseline = {
    baseline: {
      totalIssues: 10,
      codeSmells: 8,
      severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
    }
  };

  const remediationContext = {
    issueKey: "AX-001",
    epoch: "night-1",
    baseline,
    gateStatus: "OK",
    testResults: { passed: false, error: "2 tests failed" },
    buildResults: { passed: true },
    currentIssues: []
  };

  const result = await verifyRemediationComplete({}, remediationContext);

  assert.equal(result.verified, false);
  assert.equal(result.status, VERIFICATION_STATUS.TEST_FAILED);
});

test("verifyRemediationComplete fails when build fails", async () => {
  const baseline = {
    baseline: {
      totalIssues: 10,
      codeSmells: 8,
      severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
    }
  };

  const remediationContext = {
    issueKey: "AX-001",
    epoch: "night-1",
    baseline,
    gateStatus: "OK",
    testResults: { passed: true },
    buildResults: { passed: false, error: "Compilation failed" },
    currentIssues: []
  };

  const result = await verifyRemediationComplete({}, remediationContext);

  assert.equal(result.verified, false);
  assert.equal(result.status, VERIFICATION_STATUS.BUILD_FAILED);
});

test("verifyRemediationComplete fails when gate fails", async () => {
  const baseline = {
    baseline: {
      totalIssues: 10,
      codeSmells: 8,
      severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
    }
  };

  const remediationContext = {
    issueKey: "AX-001",
    epoch: "night-1",
    baseline,
    gateStatus: "ERROR",
    testResults: { passed: true },
    buildResults: { passed: true },
    currentIssues: []
  };

  const result = await verifyRemediationComplete({}, remediationContext);

  assert.equal(result.verified, false);
  assert.equal(result.status, VERIFICATION_STATUS.GATE_FAILED);
});

test("recordVerificationStatus creates persistent record", () => {
  const verificationResult = {
    issueKey: "AX-001",
    epoch: "night-1",
    verified: true,
    status: VERIFICATION_STATUS.PASSED,
    issues: []
  };

  const record = recordVerificationStatus(verificationResult);

  assert.equal(record.issueKey, "AX-001");
  assert.equal(record.verified, true);
  assert.equal(record.status, VERIFICATION_STATUS.PASSED);
  assert(record.timestamp);
});

test("shouldAcceptRemediation accepts verified results", () => {
  const verificationResult = {
    issueKey: "AX-001",
    verified: true,
    status: VERIFICATION_STATUS.PASSED,
    issues: []
  };

  const decision = shouldAcceptRemediation(verificationResult);

  assert.equal(decision.accept, true);
  assert.match(decision.reason, /safe/);
});

test("shouldAcceptRemediation rejects unverified results", () => {
  const verificationResult = {
    issueKey: "AX-001",
    verified: false,
    status: VERIFICATION_STATUS.TEST_FAILED,
    issues: ["Tests failed"]
  };

  const decision = shouldAcceptRemediation(verificationResult);

  assert.equal(decision.accept, false);
  assert.match(decision.reason, /Verification failed/);
});

test("decideRetryable retries on transient failures", () => {
  const verificationResult = {
    issueKey: "AX-001",
    verified: false,
    status: VERIFICATION_STATUS.GATE_FAILED,
    issues: []
  };

  const decision = decideRetryable(verificationResult, 1, 3);

  assert.equal(decision.retry, true);
  assert.match(decision.reason, /Transient/);
});

test("decideRetryable does not retry on issue not resolved", () => {
  const verificationResult = {
    issueKey: "AX-001",
    verified: false,
    status: VERIFICATION_STATUS.ISSUE_NOT_RESOLVED,
    issues: []
  };

  const decision = decideRetryable(verificationResult, 1, 3);

  assert.equal(decision.retry, false);
  assert.match(decision.reason, /Non-retryable/);
});

test("decideRetryable does not retry when max attempts reached", () => {
  const verificationResult = {
    issueKey: "AX-001",
    verified: false,
    status: VERIFICATION_STATUS.GATE_FAILED,
    issues: []
  };

  const decision = decideRetryable(verificationResult, 3, 3);

  assert.equal(decision.retry, false);
  assert.match(decision.reason, /Max attempts/);
});

test("decideRetryable does not retry when verified", () => {
  const verificationResult = {
    issueKey: "AX-001",
    verified: true,
    status: VERIFICATION_STATUS.PASSED,
    issues: []
  };

  const decision = decideRetryable(verificationResult, 1, 3);

  assert.equal(decision.retry, false);
  assert.match(decision.reason, /passed/);
});
