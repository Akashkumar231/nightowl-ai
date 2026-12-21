import test from "node:test";
import assert from "node:assert/strict";
import {
  verifyRemediation,
  shouldRetry,
  generateVerificationReport,
  VERIFICATION_STATUS
} from "../../src/services/verification-comparator.mjs";

test("verifyRemediation passes when all criteria met", () => {
  const baseline = {
    totalIssues: 10,
    severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 4, INFO: 2 }
  };

  const postFixState = {
    gateStatus: "OK",
    testsPassed: true,
    buildPassed: true,
    totalIssues: 9,
    severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 3, MINOR: 3, INFO: 2 },
    postFixIssues: [
      { key: "AX-002", severity: "CRITICAL" },
      { key: "AX-003", severity: "MAJOR" },
      { key: "AX-004", severity: "MAJOR" },
      { key: "AX-005", severity: "MAJOR" },
      { key: "AX-006", severity: "MINOR" },
      { key: "AX-007", severity: "MINOR" },
      { key: "AX-008", severity: "MINOR" },
      { key: "AX-009", severity: "INFO" },
      { key: "AX-010", severity: "INFO" }
    ]
  };

  const result = verifyRemediation(baseline, postFixState, "AX-001");

  assert.equal(result.status, VERIFICATION_STATUS.PASSED);
  assert.equal(result.passed, true);
  assert.equal(result.issues.length, 0);
});

test("verifyRemediation fails when issue not resolved", () => {
  const baseline = { severityCounts: {} };

  const postFixState = {
    gateStatus: "OK",
    testsPassed: true,
    buildPassed: true,
    postFixIssues: [
      { key: "AX-001" }, // Issue still present
      { key: "AX-002" }
    ],
    severityCounts: { BLOCKER: 0, CRITICAL: 0, MAJOR: 0, MINOR: 0, INFO: 0 }
  };

  const result = verifyRemediation(baseline, postFixState, "AX-001");

  assert.equal(result.status, VERIFICATION_STATUS.ISSUE_NOT_RESOLVED);
  assert.equal(result.passed, false);
  assert(result.issues.some(i => i.includes("not resolved")));
});

test("verifyRemediation fails when new critical issues", () => {
  const baseline = {
    severityCounts: { BLOCKER: 0, CRITICAL: 1, MAJOR: 0, MINOR: 0, INFO: 0 }
  };

  const postFixState = {
    gateStatus: "OK",
    testsPassed: true,
    buildPassed: true,
    postFixIssues: [],
    severityCounts: { BLOCKER: 1, CRITICAL: 1, MAJOR: 0, MINOR: 0, INFO: 0 }
  };

  const result = verifyRemediation(baseline, postFixState, "AX-001");

  assert.equal(result.status, VERIFICATION_STATUS.NEW_CRITICAL_ISSUES);
  assert.equal(result.passed, false);
  assert(result.issues.some(i => i.includes("BLOCKER")));
});

test("verifyRemediation fails when gate failed", () => {
  const baseline = { severityCounts: {} };

  const postFixState = {
    gateStatus: "ERROR",
    testsPassed: true,
    buildPassed: true,
    postFixIssues: [],
    severityCounts: { BLOCKER: 0, CRITICAL: 0, MAJOR: 0, MINOR: 0, INFO: 0 }
  };

  const result = verifyRemediation(baseline, postFixState, "AX-001");

  assert.equal(result.status, VERIFICATION_STATUS.GATE_FAILED);
  assert.equal(result.passed, false);
});

test("verifyRemediation fails when tests failed", () => {
  const baseline = { severityCounts: {} };

  const postFixState = {
    gateStatus: "OK",
    testsPassed: false,
    buildPassed: true,
    postFixIssues: [],
    severityCounts: { BLOCKER: 0, CRITICAL: 0, MAJOR: 0, MINOR: 0, INFO: 0 }
  };

  const result = verifyRemediation(baseline, postFixState, "AX-001");

  assert.equal(result.status, VERIFICATION_STATUS.TEST_FAILED);
  assert.equal(result.passed, false);
});

test("verifyRemediation fails when build failed", () => {
  const baseline = { severityCounts: {} };

  const postFixState = {
    gateStatus: "OK",
    testsPassed: true,
    buildPassed: false,
    postFixIssues: [],
    severityCounts: { BLOCKER: 0, CRITICAL: 0, MAJOR: 0, MINOR: 0, INFO: 0 }
  };

  const result = verifyRemediation(baseline, postFixState, "AX-001");

  assert.equal(result.status, VERIFICATION_STATUS.BUILD_FAILED);
  assert.equal(result.passed, false);
});

test("shouldRetry returns false for successful verification", () => {
  const verificationResult = {
    passed: true,
    status: VERIFICATION_STATUS.PASSED
  };

  const retry = shouldRetry(verificationResult, 1, 3);

  assert.equal(retry, false);
});

test("shouldRetry returns false when max attempts exceeded", () => {
  const verificationResult = {
    passed: false,
    status: VERIFICATION_STATUS.GATE_FAILED
  };

  const retry = shouldRetry(verificationResult, 3, 3);

  assert.equal(retry, false);
});

test("shouldRetry returns false for non-retryable failures", () => {
  const verificationResult = {
    passed: false,
    status: VERIFICATION_STATUS.ISSUE_NOT_RESOLVED
  };

  const retry = shouldRetry(verificationResult, 1, 3);

  assert.equal(retry, false);
});

test("shouldRetry returns true for transient failures", () => {
  const verificationResult = {
    passed: false,
    status: VERIFICATION_STATUS.GATE_FAILED
  };

  const retry = shouldRetry(verificationResult, 1, 3);

  assert.equal(retry, true);
});

test("generateVerificationReport includes all details", () => {
  const baseline = {
    totalIssues: 10,
    codeSmells: 8,
    gateStatus: "OK"
  };

  const postFixState = {
    totalIssues: 9,
    codeSmells: 7,
    gateStatus: "OK",
    testsPassed: true,
    buildPassed: true
  };

  const verificationResult = {
    status: VERIFICATION_STATUS.PASSED,
    passed: true,
    issues: []
  };

  const report = generateVerificationReport("AX-001", baseline, postFixState, verificationResult, 1);

  assert.equal(report.issueKey, "AX-001");
  assert.equal(report.attemptCount, 1);
  assert.equal(report.verificationStatus, VERIFICATION_STATUS.PASSED);
  assert.equal(report.passed, true);
  assert.deepEqual(report.baseline, { totalIssues: 10, codeSmells: 8, gateStatus: "OK" });
  assert.deepEqual(report.postFix, postFixState);
  assert(Array.isArray(report.recommendations));
});

test("generateVerificationReport recommends merge on success", () => {
  const verificationResult = {
    status: VERIFICATION_STATUS.PASSED,
    passed: true,
    issues: []
  };

  const report = generateVerificationReport("AX-001", {}, {}, verificationResult, 1);

  assert.equal(report.recommendations.length > 0, true);
  assert(report.recommendations.some(r => r.toLowerCase().includes("merg")));
});

test("generateVerificationReport recommends investigation on unresolved issue", () => {
  const verificationResult = {
    status: VERIFICATION_STATUS.ISSUE_NOT_RESOLVED,
    passed: false,
    issues: []
  };

  const report = generateVerificationReport("AX-001", {}, {}, verificationResult, 1);

  assert(report.recommendations.some(r => r.includes("investigate")));
});
