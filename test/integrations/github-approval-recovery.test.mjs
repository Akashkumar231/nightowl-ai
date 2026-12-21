import assert from "node:assert/strict";
import { test, describe } from "node:test";
import {
  validateApprovalStatus,
  transitionTaskState,
  handleApprovalTimeout,
  handleWorkflowCancellation,
  checkDuplicateExecution
} from "../../src/integrations/github-approval-bridge.mjs";

describe("GitHub Approval Recovery & Resume Scenarios", () => {
  describe("Workflow Interruption Recovery", () => {
    test("resume from APPROVAL_PENDING state", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING",
        proposedDiff: {
          diffFingerprint: "abc123"
        }
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, false);
      assert.match(result.reason, /awaiting approval/);
    });

    test("resume from APPROVED state - safe to execute", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVED",
        approvalDecision: {
          reviewer: "alice",
          decidedAt: "2026-12-22T10:00:00Z",
          workflowRunId: "run-123"
        },
        proposedDiff: {
          diffFingerprint: "abc123"
        }
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, true);
    });

    test("resume from REJECTED state - prevent execution", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "REJECTED",
        approvalDecision: {
          reviewer: "bob",
          decidedAt: "2026-12-22T10:00:00Z"
        }
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, false);
      assert.match(result.reason, /explicitly rejected/);
    });
  });

  describe("Duplicate Execution Prevention", () => {
    test("skip task if already executed in previous session", () => {
      const checkpoint = {
        sessionId: "session-1",
        taskId: "task-1",
        proposedDiff: {
          diffFingerprint: "abc123def456"
        },
        approvalDecision: {
          reviewer: "alice",
          decidedAt: "2026-12-22T10:00:00Z"
        },
        executedAt: "2026-12-22T10:30:00Z"
      };

      const executionHistory = {
        "abc123def456": {
          executedAt: "2026-12-22T10:30:00Z",
          sessionId: "session-1",
          taskId: "task-1"
        }
      };

      const shouldExecute = checkDuplicateExecution(checkpoint, executionHistory);
      assert.strictEqual(shouldExecute, false);
    });

    test("allow execution if fingerprint changed (proposal updated)", () => {
      const newCheckpoint = {
        sessionId: "session-2",
        taskId: "task-1",
        proposedDiff: {
          diffFingerprint: "new-fingerprint-xyz"
        }
      };

      const executionHistory = {
        "old-fingerprint-abc": {
          executedAt: "2026-12-22T10:00:00Z",
          sessionId: "session-1"
        }
      };

      const shouldExecute = checkDuplicateExecution(newCheckpoint, executionHistory);
      assert.strictEqual(shouldExecute, true);
    });

    test("prevent replay of same proposal in multiple sessions", () => {
      const checkpoint = {
        sessionId: "session-2",
        taskId: "task-1",
        proposedDiff: {
          diffFingerprint: "shared-fingerprint-abc"
        }
      };

      const executionHistory = {
        "shared-fingerprint-abc": {
          executedAt: "2026-12-22T10:00:00Z",
          sessionId: "session-1",
          taskId: "task-1"
        }
      };

      const shouldExecute = checkDuplicateExecution(checkpoint, executionHistory);
      assert.strictEqual(shouldExecute, false);
    });
  });

  describe("Approval Timeout Handling", () => {
    test("record timeout when approval expires", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING",
        createdAt: "2026-12-22T08:00:00Z"
      };

      const updated = handleApprovalTimeout(checkpoint, 60);

      assert(updated.approvalTimeout);
      assert.strictEqual(updated.approvalTimeout.timeoutMinutes, 60);
      assert.match(updated.approvalTimeout.reason, /60 minutes/);
      assert.strictEqual(updated.state, "APPROVAL_PENDING");
    });

    test("custom timeout for different approval windows", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING"
      };

      const updated = handleApprovalTimeout(checkpoint, 1440);

      assert.strictEqual(updated.approvalTimeout.timeoutMinutes, 1440);
      assert.match(updated.approvalTimeout.reason, /1440 minutes/);
    });

    test("timed out task shown in report as not approved", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING",
        approvalTimeout: {
          expiredAt: "2026-12-22T11:30:00Z",
          timeoutMinutes: 60
        }
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, false);
      assert.match(result.reason, /awaiting approval/);
    });
  });

  describe("Workflow Cancellation Handling", () => {
    test("preserve state when workflow cancelled during APPROVAL_PENDING", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING"
      };

      const updated = handleWorkflowCancellation(checkpoint);

      assert(updated.cancellation);
      assert.match(updated.cancellation.reason, /workflow was cancelled/);
      assert.strictEqual(updated.state, "APPROVAL_PENDING");
    });

    test("preserve APPROVED state through cancellation", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVED",
        approvalDecision: {
          reviewer: "alice",
          decidedAt: "2026-12-22T10:00:00Z"
        }
      };

      const updated = handleWorkflowCancellation(checkpoint);

      assert.strictEqual(updated.state, "APPROVED");
      assert(updated.cancellation);
    });

    test("resume execution after cancellation if already approved", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVED",
        approvalDecision: {
          reviewer: "alice",
          decidedAt: "2026-12-22T10:00:00Z"
        },
        cancellation: {
          cancelledAt: "2026-12-22T10:15:00Z",
          reason: "Workflow was cancelled before task execution"
        }
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, true);
    });
  });

  describe("State Transition Consistency", () => {
    test("only valid state for execution: APPROVED", () => {
      const validState = "APPROVED";
      const checkpoint = {
        taskId: "task-1",
        state: validState,
        approvalDecision: {
          reviewer: "alice",
          decidedAt: "2026-12-22T10:00:00Z"
        }
      };
      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, true);
    });

    test("invalid states prevent execution", () => {
      const invalidStates = ["APPROVAL_PENDING", "REJECTED", "ANALYZING"];
      
      invalidStates.forEach(state => {
        const checkpoint = {
          taskId: "task-1",
          state
        };
        const result = validateApprovalStatus(checkpoint);
        assert.strictEqual(result.valid, false);
      });
    });

    test("transition from APPROVAL_PENDING to APPROVED via decision", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING"
      };

      const approvalRecord = {
        decision: "approved",
        reviewer: "alice",
        reviewedAt: "2026-12-22T10:30:00Z",
        workflowRunId: "run-456"
      };

      const updated = transitionTaskState(checkpoint, approvalRecord);

      assert.strictEqual(updated.state, "APPROVED");
      assert.strictEqual(updated.approvalDecision.reviewer, "alice");
      assert.strictEqual(updated.approvalDecision.decision, "approved");
    });

    test("transition from APPROVAL_PENDING to REJECTED via decision", () => {
      const checkpoint = {
        taskId: "task-1",
        state: "APPROVAL_PENDING"
      };

      const approvalRecord = {
        decision: "rejected",
        reviewer: "bob",
        reviewedAt: "2026-12-22T10:30:00Z",
        workflowRunId: "run-789"
      };

      const updated = transitionTaskState(checkpoint, approvalRecord);

      assert.strictEqual(updated.state, "REJECTED");
      assert.strictEqual(updated.approvalDecision.reviewer, "bob");
      assert.strictEqual(updated.approvalDecision.decision, "rejected");
    });
  });

  describe("Multi-Session Workflow", () => {
    test("session-1: analyze and await approval", () => {
      const checkpoint = {
        sessionId: "session-1",
        taskId: "task-1",
        state: "APPROVAL_PENDING",
        proposedDiff: {
          diffFingerprint: "abc123"
        },
        createdAt: "2026-12-22T02:00:00Z"
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, false);
    });

    test("reviewer approves between session-1 and session-2", () => {
      let checkpoint = {
        sessionId: "session-1",
        taskId: "task-1",
        state: "APPROVAL_PENDING",
        proposedDiff: {
          diffFingerprint: "abc123"
        }
      };

      const approvalRecord = {
        decision: "approved",
        reviewer: "alice",
        reviewedAt: "2026-12-22T08:00:00Z",
        workflowRunId: "run-123"
      };

      checkpoint = transitionTaskState(checkpoint, approvalRecord);

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, true);
    });

    test("session-2: resume and execute with existing approval", () => {
      const checkpoint = {
        sessionId: "session-1",
        taskId: "task-1",
        state: "APPROVED",
        approvalDecision: {
          reviewer: "alice",
          decidedAt: "2026-12-22T08:00:00Z",
          workflowRunId: "run-123"
        },
        proposedDiff: {
          diffFingerprint: "abc123"
        }
      };

      const result = validateApprovalStatus(checkpoint);
      assert.strictEqual(result.valid, true);

      const executionHistory = {
        "abc123": {
          executedAt: "2026-12-22T08:30:00Z",
          sessionId: "session-1"
        }
      };

      const shouldExecute = checkDuplicateExecution(checkpoint, executionHistory);
      assert.strictEqual(shouldExecute, false);
    });
  });
});
