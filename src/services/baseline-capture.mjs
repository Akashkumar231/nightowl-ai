/**
 * Baseline capture before remediation
 * Records the state of the target repository before Tirion makes changes
 */

export async function captureBaseline(config, issueKey, fetchImpl = fetch) {
  if (!config?.sonar?.url || !config?.sonar?.projectKey) {
    return {
      issueKey,
      timestamp: new Date().toISOString(),
      baseline: null,
      error: "SonarQube not configured"
    };
  }

  try {
    // Import dynamically to avoid circular dependencies
    const { fetchOpenIssues, fetchQualityGate } = await import("../sonar.mjs");

    const [allIssues, gateStatus] = await Promise.all([
      fetchOpenIssues(config.sonar, fetchImpl),
      fetchQualityGate(config.sonar, fetchImpl)
    ]);

    // Count issues by severity
    const severityCounts = {
      BLOCKER: 0,
      CRITICAL: 0,
      MAJOR: 0,
      MINOR: 0,
      INFO: 0
    };

    for (const issue of allIssues) {
      if (issue.severity in severityCounts) {
        severityCounts[issue.severity]++;
      }
    }

    // Count CODE_SMELLs specifically
    const codeSmells = allIssues.filter(i => i.type === "CODE_SMELL").length;

    // Find the target issue if it exists
    const targetIssue = allIssues.find(i => i.key === issueKey);

    return {
      issueKey,
      timestamp: new Date().toISOString(),
      baseline: {
        totalIssues: allIssues.length,
        codeSmells,
        severityCounts,
        gateStatus: gateStatus.status,
        failingMetrics: gateStatus.failing,
        targetIssueFound: !!targetIssue,
        targetIssueSeverity: targetIssue?.severity
      },
      error: null
    };
  } catch (error) {
    return {
      issueKey,
      timestamp: new Date().toISOString(),
      baseline: null,
      error: error.message
    };
  }
}

/**
 * Verify that the target issue was actually found in baseline
 */
export function validateBaselineCapture(captureResult) {
  if (captureResult.error) {
    return {
      valid: false,
      reason: `Baseline capture failed: ${captureResult.error}`
    };
  }

  if (!captureResult.baseline?.targetIssueFound) {
    return {
      valid: false,
      reason: `Target issue ${captureResult.issueKey} not found in baseline`
    };
  }

  return { valid: true, reason: null };
}

/**
 * Compare current state with baseline to detect new issues
 */
export function compareWithBaseline(baseline, postFixIssues) {
  if (!baseline) {
    return {
      hasNewIssues: false,
      hasNewCritical: false,
      details: "No baseline to compare"
    };
  }

  const severityCounts = {
    BLOCKER: 0,
    CRITICAL: 0,
    MAJOR: 0,
    MINOR: 0,
    INFO: 0
  };

  for (const issue of postFixIssues) {
    if (issue.severity in severityCounts) {
      severityCounts[issue.severity]++;
    }
  }

  const newBlockers = severityCounts.BLOCKER - (baseline.severityCounts?.BLOCKER ?? 0);
  const newCriticals = severityCounts.CRITICAL - (baseline.severityCounts?.CRITICAL ?? 0);
  const newTotal = postFixIssues.length - baseline.totalIssues;

  return {
    hasNewIssues: newTotal > 0,
    hasNewCritical: newBlockers > 0 || newCriticals > 0,
    newBlockers: Math.max(0, newBlockers),
    newCriticals: Math.max(0, newCriticals),
    newTotal: Math.max(0, newTotal),
    details: {
      before: baseline,
      after: { totalIssues: postFixIssues.length, severityCounts }
    }
  };
}
