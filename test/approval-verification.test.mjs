import assert from "node:assert/strict";
import { test } from "node:test";
import { bindApprovalEvidence, verifyGitHubApproval } from "../src/integrations/github-approval-bridge.mjs";
import { RemediationTaskExecutor, assertApprovalEvidence } from "../src/omega-remediation-worker.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidenceFor } from "./helpers/approval-evidence.mjs";

const ctx = { actor: "someone", runId: "77", environment: "nightowl-remediation-approval" };
const api = (records, status = 200) => async () => ({ ok: status < 400, status, json: async () => records });
const record = (state, login, env = "nightowl-remediation-approval") => ({ state, user: { login }, environments: [{ name: env }], comment: "ok" });
const call = (fetchImpl, extra = {}) => verifyGitHubApproval({ githubContext: ctx, repository: "me/nightowl-ai", token: "t0ken-value", fetchImpl, ...extra });

test("an approved review of the environment for this run produces verified evidence", async () => {
  const result = await call(api([record("approved", "alice")]));
  assert.equal(result.ok, true);
  assert.equal(result.base.reviewer, "alice");
  assert.equal(result.base.runId, "77");
  assert.equal(result.base.verified, true);
  assert.equal(bindApprovalEvidence(result.base, "fp").fingerprint, "fp");
});

test("only an explicit rejected review is a rejection", async () => {
  assert.equal((await call(api([record("rejected", "bob")]))).code, "APPROVAL_REJECTED");
});

test("no review, another environment, an API failure or a missing token are never a rejection", async () => {
  assert.equal((await call(api([]))).code, "APPROVAL_NOT_GRANTED");
  assert.equal((await call(api([record("approved", "alice", "other-env")]))).code, "APPROVAL_NOT_GRANTED");
  assert.equal((await call(api({}, 403))).code, "APPROVAL_UNVERIFIED");
  assert.equal((await call(async () => { throw new Error("network down"); })).code, "APPROVAL_UNVERIFIED");
  assert.equal((await call(api([record("approved", "alice")]), { token: undefined })).code, "APPROVAL_UNVERIFIED");
  assert.equal((await verifyGitHubApproval({ githubContext: { actor: "x" }, repository: "r/r", token: "t", fetchImpl: api([]) })).code, "APPROVAL_NOT_GRANTED");
});

test("an unauthorized reviewer is refused when a reviewer list is configured", async () => {
  const records = [record("approved", "mallory")];
  assert.equal((await call(api(records), { authorizedReviewers: ["alice"] })).code, "REVIEWER_NOT_AUTHORIZED");
  assert.equal((await call(api([...records, record("approved", "alice")]), { authorizedReviewers: ["alice"] })).base.reviewer, "alice");
});

test("the worker records APPROVED or REJECTED only from verified evidence for the proposal's fingerprint", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightowl-evidence-"));
  try {
    const executor = new RemediationTaskExecutor({ checkpointDir: dir });
    const task = { taskId: "t", issueKey: "K", status: "APPROVAL_PENDING", steps: { proposed: { diffFingerprint: "fp1", files: [] }, approval: {} } };
    const good = evidenceFor(task, "approve");
    for (const bad of [undefined, {}, { ...good, verified: false }, { ...good, source: "chat" }, { ...good, fingerprint: "other" }, { ...good, decision: "rejected" }, { ...good, reviewer: "" }, { ...good, runId: undefined }]) {
      assert.throws(() => assertApprovalEvidence(task, "approve", bad), /APPROVAL_EVIDENCE_REQUIRED/);
      assert.throws(() => executor.recordApproval({ ...task }, "approve", "x", bad), /APPROVAL_EVIDENCE_REQUIRED/);
    }
    assert.throws(() => executor.recordApproval({ ...task }, "reject", "x", good), /APPROVAL_EVIDENCE_REQUIRED/);
    assert.equal(task.status, "APPROVAL_PENDING");
    assert.equal(executor.recordApproval({ ...task, steps: { ...task.steps, approval: {} } }, "approve", "alice", good).status, "APPROVED");
    assert.equal(executor.recordApproval({ ...task, steps: { ...task.steps, approval: {} } }, "reject", "bob", evidenceFor(task, "reject")).status, "REJECTED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
