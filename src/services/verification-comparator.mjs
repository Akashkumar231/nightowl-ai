/**
 * Verification comparator: analyze post-fix results against baseline
 * Determines whether a remediation is successful and safe
 */

export const VERIFICATION_STATUS = {
  PASSED: "passed",
  ISSUE_NOT_RESOLVED: "issue_not_resolved",
  NEW_CRITICAL_ISSUES: "new_critical_issues",
  GATE_FAILED: "gate_failed",
  TEST_FAILED: "test_failed",
  BUILD_FAILED: "build_failed"
};

/**
 * Verify that a remediation was successful
 * Checks: issue resolved, no new critical issues, tests pass, gate passes
 */
export function verifyRemediation(baseline, postFixState, issueKey) {
  const issues = [];
  let status = VERIFICATION_STATUS.PASSED;

  // 1. Check that the target issue was resolved
  const issueResolved = !postFixState.postFixIssues?.some(i => i.key === issueKey);
  if (!issueResolved) {
    issues.push("Target issue was not resolved");
    status = VERIFICATION_STATUS.ISSUE_NOT_RESOLVED;
  }

  // 2. Check that no new critical issues were introduced
  if (baseline?.severityCounts) {
    const newBlockers = (postFixState.severityCounts?.BLOCKER ?? 0) - (baseline.severityCounts.BLOCKER ?? 0);
    const newCriticals = (postFixState.severityCounts?.CRITICAL ?? 0) - (baseline.severityCounts.CRITICAL ?? 0);

    if (newBlockers > 0 || newCriticals > 0) {
      issues.push(`${newBlockers} new BLOCKER${newBlockers !== 1 ? "s" : ""}, ${newCriticals} new CRITICAL${newCriticals !== 1 ? "s" : ""}`);
      status = VERIFICATION_STATUS.NEW_CRITICAL_ISSUES;
    }
  }

  // 3. Check quality gate status
  if (postFixState.gateStatus && postFixState.gateStatus !== "OK") {
    issues.push(`Quality gate: ${postFixState.gateStatus}`);
    if (status === VERIFICATION_STATUS.PASSED) {
      status = VERIFICATION_STATUS.GATE_FAILED;
    }
  }

  // 4. Check test results
  if (postFixState.testsPassed === false) {
    issues.push("Tests failed");
    if (status === VERIFICATION_STATUS.PASSED) {
      status = VERIFICATION_STATUS.TEST_FAILED;
    }
  }

  // 5. Check build status
  if (postFixState.buildPassed === false) {
    issues.push("Build failed");
    if (status === VERIFICATION_STATUS.PASSED) {
      status = VERIFICATION_STATUS.BUILD_FAILED;
    }
  }

  return {
    status,
    passed: status === VERIFICATION_STATUS.PASSED,
    issues,
    detail: {
      issueResolved,
      gateStatus: postFixState.gateStatus,
      testsPassed: postFixState.testsPassed,
      buildPassed: postFixState.buildPassed
    }
  };
}

/**
 * Determine if a remediation attempt should be retried
 */
export function shouldRetry(verificationResult, attemptCount, maxAttempts) {
  if (verificationResult.passed) {
    return false; // Success, no retry needed
  }

  if (attemptCount >= maxAttempts) {
    return false; // Max attempts reached
  }

  // Retry if the failure is transient (gate, tests, build)
  // but NOT if the issue itself wasn't resolved
  if (verificationResult.status === VERIFICATION_STATUS.ISSUE_NOT_RESOLVED) {
    return false; // Issue not fixed, retrying won't help
  }

  if (verificationResult.status === VERIFICATION_STATUS.NEW_CRITICAL_ISSUES) {
    return false; // New issues introduced, need investigation not retry
  }

  return true; // Transient failures (gate, tests, build) might be retried
}

/**
 * Generate a verification report
 */
export function generateVerificationReport(issueKey, baseline, postFixState, verificationResult, attemptCount) {
  return {
    issueKey,
    attemptCount,
    verificationStatus: verificationResult.status,
    passed: verificationResult.passed,
    issues: verificationResult.issues,
    baseline: baseline ? {
      totalIssues: baseline.totalIssues,
      codeSmells: baseline.codeSmells,
      gateStatus: baseline.gateStatus
    } : null,
    postFix: {
      totalIssues: postFixState.totalIssues,
      codeSmells: postFixState.codeSmells,
      gateStatus: postFixState.gateStatus,
      testsPassed: postFixState.testsPassed,
      buildPassed: postFixState.buildPassed
    },
    recommendations: generateRecommendations(verificationResult)
  };
}

/**
 * Generate recommendations based on verification result
 */
function generateRecommendations(verificationResult) {
  const recommendations = [];

  if (verificationResult.status === VERIFICATION_STATUS.PASSED) {
    recommendations.push("Remediation verified and safe");
    recommendations.push("Consider merging the pull request");
  } else if (verificationResult.status === VERIFICATION_STATUS.ISSUE_NOT_RESOLVED) {
    recommendations.push("Remediation did not resolve the target issue");
    recommendations.push("Review and manually investigate the code change");
  } else if (verificationResult.status === VERIFICATION_STATUS.NEW_CRITICAL_ISSUES) {
    recommendations.push("New critical issues were introduced by remediation");
    recommendations.push("Reject this change and investigate root cause");
  } else if (verificationResult.status === VERIFICATION_STATUS.GATE_FAILED) {
    recommendations.push("Quality gate did not pass after remediation");
    recommendations.push("Review failing metrics and address violations");
  } else if (verificationResult.status === VERIFICATION_STATUS.TEST_FAILED) {
    recommendations.push("Tests failed after remediation");
    recommendations.push("Investigate test failures and ensure fix maintains behavior");
  } else if (verificationResult.status === VERIFICATION_STATUS.BUILD_FAILED) {
    recommendations.push("Build failed after remediation");
    recommendations.push("Review build errors and compilation issues");
  }

  return recommendations;
}
