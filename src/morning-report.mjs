import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { readJson } from "./files.mjs";
import { createApprovalSummary } from "./integrations/github-approval-bridge.mjs";

/**
 * Morning Report Generator.
 *
 * Generates comprehensive morning reports after a workflow session.
 * Reports are stored in runs/<sessionId>/ as:
 * - morning-report.md (human-readable)
 * - morning-report.json (machine-readable)
 *
 * Reports include:
 * - Session metadata (ID, duration, start/end times)
 * - Target repository information
 * - SonarQube results (issues, severity, quality gate)
 * - Remediation attempts and verification
 * - GitHub approval decisions (from GitHub Actions environment approval)
 * - Test results
 * - GitHub activity
 * - Recovery/resumption events
 */

function parseLogFile(logFile) {
  if (!logFile || !logFile.endsWith('.jsonl')) {
    return [];
  }
  try {
    const content = readFileSync(logFile, 'utf8');
    return content
      .trim()
      .split('\n')
      .filter(line => line.length > 0)
      .map(line => JSON.parse(line));
  } catch (error) {
    return [];
  }
}

function formatDuration(ms) {
  if (!ms) return 'N/A';
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

export function generateMorningReport(sessionDir, config) {
  const checkpointFile = join(sessionDir, 'checkpoint.json');
  const metaFile = join(sessionDir, 'meta.json');
  
  const checkpoint = readJson(checkpointFile);
  const meta = readJson(metaFile) || {};
  
  // Build session summary
  const sessionId = meta.sessionId || 'unknown';
  const startedAt = new Date(meta.startedAt || Date.now());
  const finishedAt = meta.finishedAt ? new Date(meta.finishedAt) : null;
  const duration = finishedAt ? finishedAt.getTime() - startedAt.getTime() : null;
  
  // Parse workflow output
  const execution = readJson(join(sessionDir, 'execution.json'));
  const workflowOutput = checkpoint?.state?.report || execution?.report || {};
  
  // Approvals: task checkpoints when a night recorded them, otherwise the session's own records
  // (execution.json holds the decision per proposal; before execution each proposal is still pending).
  let taskCheckpoints = checkpoint?.tasks || [];
  if (taskCheckpoints.length === 0 && Array.isArray(execution?.approvals) && execution.approvals.length > 0) {
    taskCheckpoints = execution.approvals.map((record) => ({
      taskId: record.taskId,
      state: record.newStatus,
      approvalDecision: { reviewer: record.reviewer, decidedAt: record.reviewedAt }
    }));
  } else if (taskCheckpoints.length === 0 && meta.proposalCount > 0 && !execution) {
    taskCheckpoints = Array.from({ length: meta.proposalCount }, (_, index) => ({
      taskId: `proposal-${index + 1}`,
      state: 'APPROVAL_PENDING'
    }));
  }
  const approvalSummary = createApprovalSummary(taskCheckpoints);
  const scan = meta.scan || {};
  
  // Build report
  const report = {
    sessionId,
    generatedAt: new Date().toISOString(),
    session: {
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt?.toISOString() || null,
      duration: formatDuration(duration),
      durationMs: duration,
      status: meta.status || 'unknown',
      outcome: meta.outcome || null,
      proposalCount: meta.proposalCount ?? null,
      attempts: meta.attempts || 0,
      error: meta.error || null
    },
    target: {
      repository: config?.targetRepository?.url || 'unconfigured',
      branch: 'main' // Default, never modified directly
    },
    sonarQube: {
      organization: config?.sonar?.projectKey?.split('_')?.[0] || 'unknown',
      projectKey: config?.sonar?.projectKey || 'unknown',
      issues: {
        total: workflowOutput.totalOpen || scan.totalOpen || 0,
        candidates: workflowOutput.candidateCount || scan.candidateCount || 0,
        bySeverity: {} // Filled from actual issues
      },
      qualityGate: {
        status: workflowOutput.gateStatus || scan.gateStatus || 'NONE', // NONE = UNKNOWN
        conditions: [] // From workflow
      }
    },
    remediation: {
      handedOff: workflowOutput.handedOff || [],
      declined: workflowOutput.declined || [],
      alreadyHandedOff: workflowOutput.alreadyHandedOff || [],
      noChanges: workflowOutput.noChanges || [],
      failed: workflowOutput.failed || [],
      rejectedBySafety: workflowOutput.rejectedPicks || []
    },
    // Only a proposal that passed tests, security checks and the SonarCloud rescan is listed as passed.
    verification: {
      passed: workflowOutput.fixed || [],
      failed: workflowOutput.failed || [],
      unverified: workflowOutput.unverified || []
    },
    testing: {
      unitTests: null,
      integrationTests: null
    },
    approvals: {
      total: approvalSummary.total,
      approved: approvalSummary.approved.length,
      rejected: approvalSummary.rejected.length,
      pending: approvalSummary.pending.length,
      timedOut: approvalSummary.timedOut.length,
      cancelled: approvalSummary.cancelled.length,
      details: approvalSummary
    },
    github: {
      pullRequests: (execution?.results || []).filter((result) => result.pr).map((result) => ({ key: result.key, ...result.pr })),
      issues: []
    },
    recovery: {
      wasResumed: meta.attempts > 1,
      resumedFromCheckpoint: meta.attempts > 1 ? 'Yes' : 'No',
      checkpointPhase: checkpoint?.checkpoint?.phase || 'unknown'
    },
    summary: workflowOutput.summary || 'No summary available'
  };
  
  return report;
}

/**
 * Generate both markdown and JSON report files.
 * Stores them in runs/<sessionId>/ directory.
 */
export function writeMorningReports(sessionDir, report, config) {
  mkdirSync(sessionDir, { recursive: true, force: true });
  
  // Write JSON
  const jsonPath = join(sessionDir, 'morning-report.json');
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  
  // Generate and write Markdown
  const mdContent = formatReportAsMarkdown(report, config);
  const mdPath = join(sessionDir, 'morning-report.md');
  writeFileSync(mdPath, mdContent, 'utf8');
  
  return { jsonPath, mdPath };
}

function formatReportAsMarkdown(report, config) {
  const lines = [];
  
  lines.push('# Morning Report');
  lines.push('');
  lines.push(`**Generated:** ${report.generatedAt}`);
  lines.push(`**Session ID:** ${report.sessionId}`);
  lines.push('');
  
  // Session Summary
  lines.push('## Session Summary');
  lines.push('');
  lines.push(`| Property | Value |`);
  lines.push(`|----------|-------|`);
  lines.push(`| Status | ${report.session.status} |`);
  lines.push(`| Started | ${report.session.startedAt} |`);
  if (report.session.finishedAt) {
    lines.push(`| Finished | ${report.session.finishedAt} |`);
  }
  lines.push(`| Duration | ${report.session.duration} |`);
  lines.push(`| Attempts | ${report.session.attempts} |`);
  if (report.session.error) {
    lines.push(`| Error | ${report.session.error} |`);
  }
  lines.push('');
  
  // Target Repository
  lines.push('## Target Repository');
  lines.push('');
  lines.push(`- **URL:** ${report.target.repository}`);
  lines.push(`- **Branch:** ${report.target.branch} (never modified)`);
  lines.push('');
  
  // SonarQube
  lines.push('## SonarQube Analysis');
  lines.push('');
  lines.push(`- **Organization:** ${report.sonarQube.organization}`);
  lines.push(`- **Project:** ${report.sonarQube.projectKey}`);
  lines.push(`- **Total Issues:** ${report.sonarQube.issues.total}`);
  lines.push(`- **Safe Candidates:** ${report.sonarQube.issues.candidates}`);
  
  const qualityGateStatus = report.sonarQube.qualityGate.status === 'NONE' 
    ? 'UNKNOWN (not configured)' 
    : report.sonarQube.qualityGate.status;
  lines.push(`- **Quality Gate:** ${qualityGateStatus}`);
  lines.push('');
  
  // Remediation
  lines.push('## Remediation Activity');
  lines.push('');
  lines.push(`- **Handed Off:** ${report.remediation.handedOff.length} issues`);
  if (report.remediation.handedOff.length > 0) {
    lines.push(`  - ${report.remediation.handedOff.join(', ')}`);
  }
  lines.push(`- **Declined:** ${report.remediation.declined.length} issues`);
  lines.push(`- **Already Handed Off:** ${report.remediation.alreadyHandedOff.length} issues`);
  lines.push(`- **No Changes:** ${report.remediation.noChanges.length} issues`);
  lines.push(`- **Failed:** ${report.remediation.failed.length} issues`);
  lines.push(`- **Rejected by Safety:** ${report.remediation.rejectedBySafety.length} issues`);
  lines.push('');
  
  // Approval Decisions (GitHub Actions integration)
  if (report.approvals && report.approvals.total > 0) {
    lines.push('## GitHub Approval Decisions');
    lines.push('');
    lines.push(`- **Total Tasks:** ${report.approvals.total}`);
    lines.push(`- **Approved:** ${report.approvals.approved}`);
    lines.push(`- **Rejected:** ${report.approvals.rejected}`);
    lines.push(`- **Pending:** ${report.approvals.pending}`);
    lines.push(`- **Timed Out:** ${report.approvals.timedOut}`);
    lines.push(`- **Cancelled:** ${report.approvals.cancelled}`);
    
    if (report.approvals.details.approved.length > 0) {
      lines.push('');
      lines.push('### Approved Tasks');
      report.approvals.details.approved.forEach(task => {
        lines.push(`- **Task ${task.taskId}:** Approved by ${task.reviewer} at ${task.decidedAt}`);
      });
    }
    
    if (report.approvals.details.rejected.length > 0) {
      lines.push('');
      lines.push('### Rejected Tasks');
      report.approvals.details.rejected.forEach(task => {
        lines.push(`- **Task ${task.taskId}:** Rejected by ${task.reviewer} at ${task.decidedAt}`);
      });
    }
    
    if (report.approvals.details.pending.length > 0) {
      lines.push('');
      lines.push('### Pending Approval');
      report.approvals.details.pending.forEach(task => {
        lines.push(`- **Task ${task.taskId}:** Awaiting approval`);
      });
    }
    
    lines.push('');
  }
  
  // Verification
  lines.push('## Verification Results');
  lines.push('');
  lines.push(`- **Verified Fixed:** ${report.verification.passed.length} issues`);
  lines.push(`- **Verification Failed:** ${report.verification.failed.length} issues`);
  lines.push(`- **Unverified:** ${report.verification.unverified.length} issues`);
  lines.push('');
  
  // Recovery
  if (report.recovery.wasResumed) {
    lines.push('## Recovery');
    lines.push('');
    lines.push(`- **Session Resumed:** Yes (from checkpoint)`);
    lines.push(`- **Last Checkpoint Phase:** ${report.recovery.checkpointPhase}`);
    lines.push('');
  }
  
  // Summary
  lines.push('## Summary');
  lines.push('');
  lines.push(report.summary);
  lines.push('');
  
  return lines.join('\n');
}

/**
 * Load an existing morning report from the report files.
 * Returns the parsed JSON report.
 */
export function loadMorningReport(sessionDir) {
  const jsonPath = join(sessionDir, 'morning-report.json');
  return readJson(jsonPath);
}
