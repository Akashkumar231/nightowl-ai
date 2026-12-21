/**
 * Independent Quality Verification Service
 * Orchestrates baseline capture, post-fix analysis, and verification
 */

import { captureBaseline, validateBaselineCapture, compareWithBaseline } from "./baseline-capture.mjs";
import { waitForAnalysisCompletion } from "./sonar-analyzer.mjs";
import { verifyRemediation, shouldRetry, generateVerificationReport, VERIFICATION_STATUS } from "./verification-comparator.mjs";

export { VERIFICATION_STATUS };

/**
 * Full verification workflow:
 * 1. Capture baseline before remediation
 * 2. Wait for remediation to complete
 * 3. Run tests and build
 * 4. Trigger SonarQube analysis
 * 5. Compare with baseline and verify
 */
export async function verifyRemediationComplete(config, remediationContext, fetchImpl = fetch) {
  const { issueKey, epoch, baseline, analysisTaskId, testResults, buildResults, gateStatus, currentIssues } = remediationContext;

  // If baseline was not captured, we cannot verify
  if (!baseline) {
    return {
      issueKey,
      epoch,
      verified: false,
      reason: "No baseline captured before remediation",
      status: VERIFICATION_STATUS.GATE_FAILED
    };
  }

  // Compile post-fix state
  const postFixState = {
    gateStatus,
    testsPassed: testResults?.passed,
    buildPassed: buildResults?.passed,
    totalIssues: currentIssues?.length ?? 0,
    codeSmells: currentIssues?.filter(i => i.type === "CODE_SMELL").length ?? 0,
    severityCounts: countSeverities(currentIssues ?? []),
    postFixIssues: currentIssues ?? []
  };

  // Run verification
  const result = verifyRemediation(baseline.baseline, postFixState, issueKey);

  return {
    issueKey,
    epoch,
    verified: result.passed,
    status: result.status,
    issues: result.issues,
    report: generateVerificationReport(issueKey, baseline.baseline, postFixState, result, remediationContext.attemptCount ?? 1)
  };
}

/**
 * Initialize verification for a remediation task
 */
export async function initializeVerification(config, issueKey, epoch, fetchImpl = fetch) {
  const baseline = await captureBaseline(config, issueKey, fetchImpl);
  const validation = validateBaselineCapture(baseline);

  return {
    issueKey,
    epoch,
    baseline,
    validated: validation.valid,
    validationError: validation.reason
  };
}

/**
 * Record verification status persistently (in checkpoint)
 */
export function recordVerificationStatus(verificationResult) {
  return {
    issueKey: verificationResult.issueKey,
    epoch: verificationResult.epoch,
    verified: verificationResult.verified,
    status: verificationResult.status,
    issues: verificationResult.issues,
    timestamp: new Date().toISOString()
  };
}

/**
 * Helper: count issues by severity
 */
function countSeverities(issues) {
  const counts = {
    BLOCKER: 0,
    CRITICAL: 0,
    MAJOR: 0,
    MINOR: 0,
    INFO: 0
  };

  for (const issue of issues) {
    if (issue.severity in counts) {
      counts[issue.severity]++;
    }
  }

  return counts;
}

/**
 * Decide whether to accept a remediation based on verification
 */
export function shouldAcceptRemediation(verificationResult) {
  if (!verificationResult.verified) {
    return {
      accept: false,
      reason: `Verification failed: ${verificationResult.status}`,
      issues: verificationResult.issues
    };
  }

  return {
    accept: true,
    reason: "Remediation verified and safe",
    issues: []
  };
}

/**
 * Determine if a verification failure should trigger a retry
 */
export function decideRetryable(verificationResult, attemptCount, maxAttempts = 3) {
  if (verificationResult.verified) {
    return { retry: false, reason: "Verification passed" };
  }

  if (attemptCount >= maxAttempts) {
    return { retry: false, reason: `Max attempts (${maxAttempts}) reached` };
  }

  const retryable = shouldRetry(verificationResult, attemptCount, maxAttempts);

  return {
    retry: retryable,
    reason: retryable
      ? `Transient failure (${verificationResult.status}), will retry`
      : `Non-retryable failure: ${verificationResult.status}`
  };
}
