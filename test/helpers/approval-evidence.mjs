/**
 * Approval evidence as verifyGitHubApproval produces it, bound to a task's fingerprint.
 * Tests use it where a real GitHub Environment decision would have been read back.
 */
export function evidenceFor(task, decision = "approve", reviewer = "test-approver") {
  return {
    verified: true,
    source: "github-actions-approvals-api",
    decision: decision === "approve" ? "approved" : "rejected",
    reviewer,
    runId: "1001",
    environment: "nightowl-remediation-approval",
    fingerprint: task.steps.proposed.diffFingerprint
  };
}
