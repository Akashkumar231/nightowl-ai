import assert from "node:assert/strict";
import { test, describe } from "node:test";
import {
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
} from "../../src/integrations/github-approval-bridge.mjs";

describe("GitHub Approval Bridge", () => {
  describe("validateGitHubContext", () => {
    test("validates required fields present", () => {
      const context = {
        actor: "reviewer-user",
        runId: "12345",
        environment: "nightowl-remediation-approval"
      };
      assert.strictEqual(validateGitHubContext(context), true);
    });

    test("rejects missing actor", () => {
      const context = {
        runId: "12345",
        environment: "nightowl-remediation-approval"
      };
      assert.strictEqual(validateGitHubContext(context), false);
    });

    test("rejects missing runId", () => {
      const context = {
        actor: "reviewer-user",
        environment: "nightowl-remediation-approval"
      };
      assert.strictEqual(validateGitHubContext(context), false);
    });

    test("rejects missing environment", () => {
      const context = {
        actor: "reviewer-user",
        runId: "12345"
      };
      assert.strictEqual(validateGitHubContext(context), false);
    });

    test("rejects null context", () => {
      assert.strictEqual(validateGitHubContext(null), false);
    });
  });

  describe("verifyProposalIntegrity", () => {
    test("validates matching fingerprints", () => {
      const checkpoint = {
        taskId: "task-1",
        proposedDiff: {
          diffFingerprint: "abc123def456"
        }
      };
      const currentFingerprint = "abc123def456";
      assert.strictEqual(verifyProposalIntegrity(checkpoint, currentFingerprint), true);
    });

    test("rejects mismatched fingerprints", () => {
      const checkpoint = {
        taskId: "task-1",
        proposedDiff: {
          diffFingerprint: "abc123def456"
        }
      };
      const currentFingerprint = "xyz789uvw012";
      assert.strictEqual(verifyProposalIntegrity(checkpoint, currentFingerprint), false);
    });

    test("rejects null checkpoint", () => {
      assert.strictEqual(verifyProposalIntegrity(null, "abc123"), false);
    });

    test("rejects checkpoint without proposedDiff", () => {
      const checkpoint = { taskId: "task-1" };
      assert.strictEqual(verifyProposalIntegrity(checkpoint, "abc123"), false);
    });
  });

  describe("recordGitHubApprovalDecision", () => {
    test("records approved decision with metadata", () => {
      const checkpoint = {
        taskId: "task-1",
        sessionId: "session-123",
        proposedDiff: {
          diffFingerprint: "abc123def456"
        }
      };
      const githubContext = {
        actor: "reviewer-alice",
        runId: "run-789",
        environment: "nightowl-remediation-approval"
      };

      const record = recordGitHubApprovalDecision(checkpoint, "approved", githubContext);
      
      assert.strictEqual(record.taskId, "task-1");
      assert.strictEqual(record.sessionId, "session-123");
      assert.strictEqual(record.decision, "approved");
      assert.strictEqual(record.reviewer, "reviewer-alice");
      assert.strictEqual(record.workflowRunId, "run-789");
      assert.strictEqual(record.newStatus, "APPROVED");
      assert(record.reviewedAt);
    });

    test("records rejected decision", () => {
      const checkpoint = {
        taskId: "task-2",
        sessionId: "session-456",
        proposedDiff: {
          diffFingerprint: "xyz789"
        }
      };
      const githubContext = {
        actor: "reviewer-bob",
        runId: "run-456",
        environment: "nightowl-remediation-approval"
      };

      const record = recordGitHubApprovalDecision(checkpoint, "rejected", githubContext);
      
      assert.strictEqual(record.decision, "rejected");
      assert.strictEqual(record.newStatus, "REJECTED");
      assert.strictEqual(record.reviewer, "reviewer-bob");
    });

    test("rejects invalid decision", () => {
      const checkpoint = {
        taskId: "task-1",
        proposedDiff: { diffFingerprint: "abc" }
      };
      const githubContext = {
        actor: "reviewer",
        runId: "run-1",
        environment: "env"
      };

      assert.throws(
        () => recordGitHubApprovalDecision(checkpoint, "maybe", githubContext),
        /Invalid decision/
      );
    });
  });

  describe("transitionTaskState", () => {
    test("transitions to APPROVED state", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING"
      };
      const approvalRecord = {
        decision: "approved",
        reviewer: "alice",
        reviewedAt: "2026-12-22T10:30:00Z",
        workflowRunId: "run-123"
      };

      const updated = transitionTaskState(checkpoint, approvalRecord);
      
      assert.strictEqual(updated.state, "APPROVED");
      assert.strictEqual(updated.approvalDecision.reviewer, "alice");
      assert.strictEqual(updated.approvalDecision.decision, "approved");
    });

    test("transitions to REJECTED state", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING"
      };
      const approvalRecord = {
        decision: "rejected",
        reviewer: "bob",
        reviewedAt: "2026-12-22T10:30:00Z",
        workflowRunId: "run-456"
      };

      const updated = transitionTaskState(checkpoint, approvalRecord);
      
      assert.strictEqual(updated.state, "REJECTED");
      assert.strictEqual(updated.approvalDecision.decision, "rejected");
    });

    test("rejects null checkpoint", () => {
      const approvalRecord = {
        decision: "approved",
        reviewer: "alice",
        reviewedAt: "2026-12-22T10:30:00Z"
      };

      assert.throws(
        () => transitionTaskState(null, approvalRecord),
        /Checkpoint required/
      );
    });
  });

  describe("validateApprovalStatus", () => {
    test("validates approved status", () => {
      const checkpoint = {
        state: "APPROVED",
        approvalDecision: {
          reviewer: "alice",
          decidedAt: "2026-12-22T10:30:00Z"
        }
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, true);
    });

    test("rejects rejected status", () => {
      const checkpoint = {
        state: "REJECTED",
        approvalDecision: {
          reviewer: "bob",
          decidedAt: "2026-12-22T10:30:00Z"
        }
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, false);
      assert.match(result.reason, /explicitly rejected/);
    });

    test("rejects pending status", () => {
      const checkpoint = {
        state: "APPROVAL_PENDING"
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, false);
      assert.match(result.reason, /awaiting approval/);
    });

    test("rejects null checkpoint", () => {
      const result = validateApprovalStatus(null);
      assert.strictEqual(result.valid, false);
      assert.match(result.reason, /No checkpoint/);
    });

    test("rejects missing approval decision", () => {
      const checkpoint = {
        state: "APPROVED"
        // missing approvalDecision
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, false);
      assert.match(result.reason, /Approval record missing/);
    });
  });

  describe("checkDuplicateExecution", () => {
    test("allows first execution", () => {
      const checkpoint = {
        sessionId: "session-1",
        taskId: "task-1",
        proposedDiff: {
          diffFingerprint: "abc123"
        }
      };
      const executionHistory = {};

      const result = checkDuplicateExecution(checkpoint, executionHistory);
      assert.strictEqual(result, true);
    });

    test("prevents duplicate execution", () => {
      const checkpoint = {
        sessionId: "session-1",
        taskId: "task-1",
        proposedDiff: {
          diffFingerprint: "abc123"
        }
      };
      const executionHistory = {
        "abc123": {
          executedAt: "2026-12-22T10:30:00Z",
          taskId: "task-1"
        }
      };

      const result = checkDuplicateExecution(checkpoint, executionHistory);
      assert.strictEqual(result, false);
    });

    test("rejects null checkpoint", () => {
      const result = checkDuplicateExecution(null, {});
      assert.strictEqual(result, false);
    });

    test("rejects checkpoint without proposedDiff", () => {
      const checkpoint = {
        sessionId: "session-1",
        taskId: "task-1"
      };
      const result = checkDuplicateExecution(checkpoint, {});
      assert.strictEqual(result, false);
    });
  });

  describe("handleApprovalTimeout", () => {
    test("records timeout with default 60 minutes", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING"
      };

      const updated = handleApprovalTimeout(checkpoint);
      
      assert(updated.approvalTimeout);
      assert.strictEqual(updated.approvalTimeout.timeoutMinutes, 60);
      assert.match(updated.approvalTimeout.reason, /60 minutes/);
      // State should remain unchanged
      assert.strictEqual(updated.state, "APPROVAL_PENDING");
    });

    test("records timeout with custom duration", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING"
      };

      const updated = handleApprovalTimeout(checkpoint, 30);
      
      assert.strictEqual(updated.approvalTimeout.timeoutMinutes, 30);
      assert.match(updated.approvalTimeout.reason, /30 minutes/);
    });

    test("rejects null checkpoint", () => {
      assert.throws(
        () => handleApprovalTimeout(null),
        /Checkpoint required/
      );
    });
  });

  describe("handleWorkflowCancellation", () => {
    test("records cancellation while preserving state", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING"
      };

      const updated = handleWorkflowCancellation(checkpoint);
      
      assert(updated.cancellation);
      assert.match(updated.cancellation.reason, /workflow was cancelled/);
      assert.strictEqual(updated.state, "APPROVAL_PENDING");
    });

    test("preserves approved state through cancellation", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVED"
      };

      const updated = handleWorkflowCancellation(checkpoint);
      
      assert.strictEqual(updated.state, "APPROVED");
      assert(updated.cancellation);
    });

    test("rejects null checkpoint", () => {
      assert.throws(
        () => handleWorkflowCancellation(null),
        /Checkpoint required/
      );
    });
  });

  describe("isReviewerAuthorized", () => {
    test("authorizes reviewer in list", () => {
      const reviewers = ["alice", "bob", "charlie"];
      assert.strictEqual(isReviewerAuthorized("alice", reviewers), true);
      assert.strictEqual(isReviewerAuthorized("bob", reviewers), true);
    });

    test("rejects unauthorized reviewer", () => {
      const reviewers = ["alice", "bob"];
      assert.strictEqual(isReviewerAuthorized("charlie", reviewers), false);
    });

    test("rejects null reviewer", () => {
      const reviewers = ["alice", "bob"];
      assert.strictEqual(isReviewerAuthorized(null, reviewers), false);
    });

    test("rejects empty authorized list", () => {
      assert.strictEqual(isReviewerAuthorized("alice", []), false);
    });

    test("rejects null authorized list", () => {
      assert.strictEqual(isReviewerAuthorized("alice", null), false);
    });
  });

  describe("createApprovalSummary", () => {
    test("summarizes approved tasks", () => {
      const checkpoints = [
        {
          taskId: "task-1",
          state: "APPROVED",
          approvalDecision: {
            reviewer: "alice",
            decidedAt: "2026-12-22T10:00:00Z"
          }
        },
        {
          taskId: "task-2",
          state: "APPROVED",
          approvalDecision: {
            reviewer: "bob",
            decidedAt: "2026-12-22T10:15:00Z"
          }
        }
      ];

      const summary = createApprovalSummary(checkpoints);
      
      assert.strictEqual(summary.total, 2);
      assert.strictEqual(summary.approved.length, 2);
      assert.strictEqual(summary.approved[0].reviewer, "alice");
      assert.strictEqual(summary.rejected.length, 0);
    });

    test("summarizes rejected tasks", () => {
      const checkpoints = [
        {
          taskId: "task-1",
          state: "APPROVED",
          approvalDecision: { reviewer: "alice", decidedAt: "2026-12-22T10:00:00Z" }
        },
        {
          taskId: "task-2",
          state: "REJECTED",
          approvalDecision: { reviewer: "bob", decidedAt: "2026-12-22T10:15:00Z" }
        }
      ];

      const summary = createApprovalSummary(checkpoints);
      
      assert.strictEqual(summary.total, 2);
      assert.strictEqual(summary.approved.length, 1);
      assert.strictEqual(summary.rejected.length, 1);
      assert.strictEqual(summary.rejected[0].reviewer, "bob");
    });

    test("summarizes pending tasks", () => {
      const checkpoints = [
        {
          taskId: "task-1",
          state: "APPROVAL_PENDING"
        }
      ];

      const summary = createApprovalSummary(checkpoints);
      
      assert.strictEqual(summary.total, 1);
      assert.strictEqual(summary.pending.length, 1);
      assert.strictEqual(summary.pending[0].taskId, "task-1");
    });

    test("summarizes timed out tasks", () => {
      const checkpoints = [
        {
          taskId: "task-1",
          state: "APPROVAL_PENDING",
          approvalTimeout: {
            expiredAt: "2026-12-22T11:00:00Z"
          }
        }
      ];

      const summary = createApprovalSummary(checkpoints);
      
      assert.strictEqual(summary.timedOut.length, 1);
      assert.strictEqual(summary.timedOut[0].taskId, "task-1");
    });

    test("summarizes cancelled tasks", () => {
      const checkpoints = [
        {
          taskId: "task-1",
          state: "APPROVAL_PENDING",
          cancellation: {
            cancelledAt: "2026-12-22T11:00:00Z"
          }
        }
      ];

      const summary = createApprovalSummary(checkpoints);
      
      assert.strictEqual(summary.cancelled.length, 1);
      assert.strictEqual(summary.cancelled[0].taskId, "task-1");
    });

    test("handles empty checkpoints", () => {
      const summary = createApprovalSummary([]);
      
      assert.strictEqual(summary.total, 0);
      assert.strictEqual(summary.approved.length, 0);
      assert.strictEqual(summary.rejected.length, 0);
    });

    test("handles null input", () => {
      const summary = createApprovalSummary(null);
      
      assert.strictEqual(summary.total, 0);
    });
  });
});
