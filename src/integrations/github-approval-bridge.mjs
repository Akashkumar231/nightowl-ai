/**
 * GitHub Actions Approval Bridge
 *
 * Connects GitHub Environment approval decisions to the Omega remediation approval state machine.
 *
 * GitHub provides approval metadata through workflow context:
 * - GITHUB_ACTOR: reviewer who approved/rejected
 * - GITHUB_RUN_ID: workflow run identifier
 * - GITHUB_ENVIRONMENT: environment name (nightowl-remediation-approval)
 *
 * This module:
 * 1. Accepts approval decision from GitHub Actions job environment approval
 * 2. Validates the decision against saved proposal checkpoints
 * 3. Records the decision in the Omega state machine
 * 4. Prevents duplicate execution via fingerprint validation
 */

import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Validate GitHub approval metadata
 * @param {Object} githubContext - GitHub Actions context object
 * @returns {boolean} - True if valid approval context
 */
export function validateGitHubContext(githubContext) {
  if (!githubContext) return false;
  
  // Required fields for approval tracking
  const required = ['actor', 'runId', 'environment'];
  return required.every(field => githubContext[field]);
}

export const APPROVAL_SOURCE = 'github-actions-approvals-api';

/** Approval records of a workflow run, from the GitHub API (needs a token with actions: read). */
export async function fetchRunApprovals({ repository, runId, token, fetchImpl = fetch, apiUrl = 'https://api.github.com' }) {
  const response = await fetchImpl(`${apiUrl}/repos/${repository}/actions/runs/${runId}/approvals`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });
  if (!response.ok) throw new Error(`GitHub approvals API answered HTTP ${response.status}`);
  const body = await response.json();
  return Array.isArray(body) ? body : [];
}

/**
 * Reads the real Environment review of this run from GitHub and decides whether an approved decision
 * exists for the environment. Returns { ok: true, base } with approval evidence, or { ok: false, code,
 * message }. Only an explicit "rejected" record is a rejection: a missing token, an unreachable API or
 * an absent review is APPROVAL_UNVERIFIED or APPROVAL_NOT_GRANTED, never REJECTED.
 */
export async function verifyGitHubApproval({ githubContext, repository, token, authorizedReviewers = [], fetchImpl = fetch, apiUrl }) {
  if (!validateGitHubContext(githubContext)) {
    return { ok: false, code: 'APPROVAL_NOT_GRANTED', message: 'The GitHub approval context (actor, run id, environment) is incomplete.' };
  }
  if (!repository || !token) {
    return { ok: false, code: 'APPROVAL_UNVERIFIED', message: 'Cannot verify the approval: GITHUB_REPOSITORY or a GitHub token is missing.' };
  }
  let records;
  try {
    records = await fetchRunApprovals({ repository, runId: githubContext.runId, token, fetchImpl, apiUrl });
  } catch (error) {
    return { ok: false, code: 'APPROVAL_UNVERIFIED', message: `Cannot verify the approval: ${error.message}` };
  }
  const forEnvironment = records.filter((record) => (record.environments ?? []).some((env) => env.name === githubContext.environment));
  const rejected = forEnvironment.find((record) => record.state === 'rejected');
  if (rejected) {
    return { ok: false, code: 'APPROVAL_REJECTED', message: `Rejected by ${rejected.user?.login ?? 'a reviewer'}.` };
  }
  const approved = forEnvironment.filter((record) => record.state === 'approved' && record.user?.login);
  if (approved.length === 0) {
    return { ok: false, code: 'APPROVAL_NOT_GRANTED', message: `No approved review of environment ${githubContext.environment} exists for run ${githubContext.runId}.` };
  }
  const allowed = authorizedReviewers.length === 0 ? approved : approved.filter((record) => isReviewerAuthorized(record.user.login, authorizedReviewers));
  if (allowed.length === 0) {
    return { ok: false, code: 'REVIEWER_NOT_AUTHORIZED', message: `The approving reviewer is not in the authorized reviewer list.` };
  }
  const record = allowed[0];
  return {
    ok: true,
    base: {
      verified: true,
      source: APPROVAL_SOURCE,
      decision: 'approved',
      reviewer: record.user.login,
      runId: String(githubContext.runId),
      environment: githubContext.environment,
      comment: record.comment ?? null
    }
  };
}

/** Binds verified approval evidence to one proposal's fingerprint. */
export function bindApprovalEvidence(base, fingerprint) {
  return { ...base, fingerprint };
}

/**
 * Load proposal checkpoint for verification before approval
 * @param {string} checkpointDir - Directory containing task checkpoints
 * @param {string} sessionId - Session ID
 * @param {string} taskId - Task ID
 * @returns {Object|null} - Checkpoint data or null if not found
 */
export function loadProposalCheckpoint(checkpointDir, sessionId, taskId) {
  const path = join(checkpointDir, 'proposals', `${sessionId}-${taskId}.json`);
  
  if (!existsSync(path)) {
    return null;
  }
  
  try {
    const content = readFileSync(path, 'utf-8');
    return JSON.parse(content);
  } catch (error) {
    return null;
  }
}

/**
 * Verify that proposal hasn't changed since analysis
 * Compares current proposal fingerprint against saved checkpoint
 *
 * @param {Object} checkpoint - Saved proposal checkpoint
 * @param {string} currentFingerprint - Current proposal fingerprint
 * @returns {boolean} - True if fingerprints match
 */
export function verifyProposalIntegrity(checkpoint, currentFingerprint) {
  if (!checkpoint || !checkpoint.proposedDiff) {
    return false;
  }
  
  // Fingerprint was computed at analysis time and stored
  const savedFingerprint = checkpoint.proposedDiff.diffFingerprint;
  
  return savedFingerprint === currentFingerprint;
}

/**
 * Record approval decision in Omega state machine
 * Transitions task from APPROVAL_PENDING to APPROVED/REJECTED
 *
 * @param {Object} checkpoint - Task checkpoint
 * @param {string} decision - 'approved' or 'rejected'
 * @param {Object} githubContext - GitHub Actions context (actor, runId, etc.)
 * @returns {Object} - Updated approval record
 */
export function recordGitHubApprovalDecision(checkpoint, decision, githubContext) {
  if (!['approved', 'rejected'].includes(decision)) {
    throw new Error(`Invalid decision: ${decision}. Must be 'approved' or 'rejected'.`);
  }
  
  const approvalRecord = {
    taskId: checkpoint.taskId,
    sessionId: checkpoint.sessionId,
    proposalFingerprint: checkpoint.proposedDiff.diffFingerprint,
    decision: decision,
    reviewer: githubContext.actor,
    reviewedAt: new Date().toISOString(),
    workflowRunId: githubContext.runId,
    environment: githubContext.environment,
    newStatus: decision === 'approved' ? 'APPROVED' : 'REJECTED'
  };
  
  return approvalRecord;
}

/**
 * Transition task state based on approval decision
 * Updates checkpoint with new approval status
 *
 * @param {Object} checkpoint - Task checkpoint
 * @param {Object} approvalRecord - Approval decision record
 * @returns {Object} - Updated checkpoint
 */
export function transitionTaskState(checkpoint, approvalRecord) {
  if (!checkpoint) {
    throw new Error('Checkpoint required for state transition');
  }
  
  const updated = { ...checkpoint };
  
  // Record approval decision
  updated.approvalDecision = {
    reviewer: approvalRecord.reviewer,
    decision: approvalRecord.decision,
    decidedAt: approvalRecord.reviewedAt,
    workflowRunId: approvalRecord.workflowRunId
  };
  
  // Update state based on decision
  if (approvalRecord.decision === 'approved') {
    updated.state = 'APPROVED';
  } else if (approvalRecord.decision === 'rejected') {
    updated.state = 'REJECTED';
  }
  
  return updated;
}

/**
 * Validate that approval has actually occurred
 * Prevents execution if approval was rejected or timed out
 *
 * @param {Object} checkpoint - Task checkpoint with approval status
 * @returns {Object} - { valid: boolean, reason?: string }
 */
export function validateApprovalStatus(checkpoint) {
  if (!checkpoint) {
    return { valid: false, reason: 'No checkpoint found' };
  }
  
  const state = checkpoint.state || checkpoint.status;
  
  if (state === 'REJECTED') {
    return { valid: false, reason: 'Task was explicitly rejected' };
  }
  
  if (state === 'APPROVAL_PENDING') {
    return { valid: false, reason: 'Task awaiting approval (approval timed out or not completed)' };
  }
  
  if (state !== 'APPROVED') {
    return { valid: false, reason: `Unexpected state: ${state}` };
  }
  
  // Approval is valid
  if (!checkpoint.approvalDecision) {
    return { valid: false, reason: 'Approval record missing' };
  }
  
  return { valid: true };
}

/**
 * Prevent duplicate execution via fingerprint validation
 * Checks if this exact task+proposal has already been executed
 *
 * @param {Object} checkpoint - Task checkpoint
 * @param {Object} executionHistory - Previously executed tasks map
 * @returns {boolean} - True if safe to execute (not already executed)
 */
export function checkDuplicateExecution(checkpoint, executionHistory) {
  if (!checkpoint || !checkpoint.proposedDiff) {
    return false;
  }
  
  const fingerprint = checkpoint.proposedDiff.diffFingerprint;
  const taskKey = `${checkpoint.sessionId}:${checkpoint.taskId}`;
  
  // If this exact task+fingerprint was already executed, skip
  if (executionHistory && executionHistory[fingerprint]) {
    return false;
  }
  
  return true;
}

/**
 * Handle approval timeout scenario
 * When GitHub approval expires without decision, leave task APPROVAL_PENDING
 *
 * @param {Object} checkpoint - Task checkpoint
 * @param {number} timeoutMinutes - Approval timeout in minutes
 * @returns {Object} - Updated checkpoint with timeout status
 */
export function handleApprovalTimeout(checkpoint, timeoutMinutes = 60) {
  if (!checkpoint) {
    throw new Error('Checkpoint required for timeout handling');
  }
  
  const updated = { ...checkpoint };
  updated.approvalTimeout = {
    expiredAt: new Date().toISOString(),
    timeoutMinutes: timeoutMinutes,
    reason: `No approval decision received within ${timeoutMinutes} minutes`
  };
  
  // State remains APPROVAL_PENDING - task will not execute
  
  return updated;
}

/**
 * Handle cancellation scenario
 * When workflow is cancelled, preserve state for potential resume
 *
 * @param {Object} checkpoint - Task checkpoint
 * @returns {Object} - Updated checkpoint with cancellation status
 */
export function handleWorkflowCancellation(checkpoint) {
  if (!checkpoint) {
    throw new Error('Checkpoint required for cancellation handling');
  }
  
  const updated = { ...checkpoint };
  updated.cancellation = {
    cancelledAt: new Date().toISOString(),
    reason: 'GitHub Actions workflow was cancelled before decision'
  };
  
  // State remains whatever it was - preserves for potential resume
  
  return updated;
}

/**
 * Validate GitHub reviewer authorization
 * Ensures reviewer is in the list of authorized approvers
 *
 * @param {string} reviewer - GitHub actor who approved
 * @param {Array<string>} authorizedReviewers - List of allowed reviewers
 * @returns {boolean} - True if reviewer is authorized
 */
export function isReviewerAuthorized(reviewer, authorizedReviewers) {
  if (!reviewer || !authorizedReviewers || authorizedReviewers.length === 0) {
    return false;
  }
  
  return authorizedReviewers.includes(reviewer);
}

/**
 * Create approval summary for morning report
 * Shows all approval-related decisions for the session
 *
 * @param {Array<Object>} checkpoints - All task checkpoints from session
 * @returns {Object} - Summary of approval decisions
 */
export function createApprovalSummary(checkpoints) {
  const summary = {
    total: 0,
    approved: [],
    rejected: [],
    pending: [],
    timedOut: [],
    cancelled: []
  };
  
  if (!Array.isArray(checkpoints)) {
    return summary;
  }
  
  checkpoints.forEach(checkpoint => {
    summary.total++;
    
    const state = checkpoint.state || checkpoint.status;
    
    if (state === 'APPROVED') {
      summary.approved.push({
        taskId: checkpoint.taskId,
        reviewer: checkpoint.approvalDecision?.reviewer,
        decidedAt: checkpoint.approvalDecision?.decidedAt
      });
    } else if (state === 'REJECTED') {
      summary.rejected.push({
        taskId: checkpoint.taskId,
        reviewer: checkpoint.approvalDecision?.reviewer,
        decidedAt: checkpoint.approvalDecision?.decidedAt
      });
    } else if (state === 'APPROVAL_PENDING') {
      if (checkpoint.approvalTimeout) {
        summary.timedOut.push({
          taskId: checkpoint.taskId,
          expiredAt: checkpoint.approvalTimeout.expiredAt
        });
      } else if (checkpoint.cancellation) {
        summary.cancelled.push({
          taskId: checkpoint.taskId,
          cancelledAt: checkpoint.cancellation.cancelledAt
        });
      } else {
        summary.pending.push({
          taskId: checkpoint.taskId
        });
      }
    }
  });
  
  return summary;
}

export default {
  validateGitHubContext,
  loadProposalCheckpoint,
  verifyProposalIntegrity,
  recordGitHubApprovalDecision,
  transitionTaskState,
  validateApprovalStatus,
  checkDuplicateExecution,
  handleApprovalTimeout,
  handleWorkflowCancellation,
  isReviewerAuthorized,
  createApprovalSummary
};
