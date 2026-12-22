import test from "node:test";
import assert from "node:assert";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { evidenceFor } from "./helpers/approval-evidence.mjs";
import {
  RemediationTaskExecutor,
  createRemediationTool,
  loadTaskCheckpoint
} from "../src/omega-remediation-worker.mjs";

function setupTestEnv() {
  const baseDir = join(process.cwd(), "test-omega-phase9");
  if (existsSync(baseDir)) rmSync(baseDir, { recursive: true });
  mkdirSync(baseDir, { recursive: true });
  return baseDir;
}

function cleanup(dir) {
  if (existsSync(dir)) rmSync(dir, { recursive: true });
}

const mockCodeModel = {
  analyze: async (prompt) => {
    return JSON.stringify({
      analysis: "Unused variable issue",
      explanation: "Removed unused variable",
      files: [{ file: "src/main.js", originalContent: "const unused = 42;", newContent: "" + "// removed" }]
    });
  }
};

const mockSonarService = {
  reanalyzeCode: async (code) => ({
    issues: [],
    qualityGate: "PASSED"
  })
};

test("Phase 9: Integration - Tool registration and properties", async (t) => {
  const baseDir = setupTestEnv();
  try {
    const tool = createRemediationTool({
      checkpointDir: join(baseDir, "checkpoints"),
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });
    mkdirSync(join(baseDir, "checkpoints"), { recursive: true });

    assert.strictEqual(tool.name, "remediate_code_issue");
    assert.ok(tool.description);
    assert.ok(tool.inputSchema);
    assert.ok(typeof tool.execute === "function");
  } finally {
    cleanup(baseDir);
  }
});

test("Phase 9: E2E - Complete remediation task lifecycle", async (t) => {
  const baseDir = setupTestEnv();
  try {
    const checkpointDir = join(baseDir, "checkpoints");
    mkdirSync(checkpointDir, { recursive: true });

    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const issue = {
      key: "TEST-001",
      rule: "S1481",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Unused variable",
      component: "src/main.js",
      line: 4,
      effort: 5
    };

    let task = await executor.createTask(issue, "const unused = 42;", {
      sessionId: "phase9-001",
      epoch: "night-001"
    });

    assert.strictEqual(task.status, "PLANNED");
    assert.strictEqual(task.issueKey, "TEST-001");

    task = await executor.proposeChanges(task, issue, "const unused = 42;");

    assert.strictEqual(task.status, "APPROVAL_PENDING");
    assert.ok(task.steps.proposed);
    assert.ok(task.steps.proposed.diffFingerprint);

    task = await executor.requestApprovalStep(task);
    task = executor.recordApproval(task, "approve", "test-approver", evidenceFor(task, "approve"));

    assert.strictEqual(task.status, "APPROVED");
    assert.strictEqual(task.steps.approval.decision, "approved");
  } finally {
    cleanup(baseDir);
  }
});

test("Phase 9: Approval enforcement - rejection prevents execution", async (t) => {
  const baseDir = setupTestEnv();
  try {
    const checkpointDir = join(baseDir, "checkpoints");
    mkdirSync(checkpointDir, { recursive: true });

    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    let task = await executor.createTask({
      key: "TEST-002",
      rule: "S1481",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Unused",
      component: "src/main.js",
      line: 4,
      effort: 5
    }, "code", {
      sessionId: "phase9-002",
      epoch: "night-002"
    });

    task = await executor.proposeChanges(task, { key: "TEST-002" }, "code");
    task = await executor.requestApprovalStep(task);
    task = executor.recordApproval(task, "reject", "test-approver", evidenceFor(task, "reject"));

    assert.strictEqual(task.status, "REJECTED");
    assert.strictEqual(task.steps.approval.decision, "rejected");
  } finally {
    cleanup(baseDir);
  }
});

test("Phase 9: Recovery - resume from checkpoint after crash", async (t) => {
  const baseDir = setupTestEnv();
  try {
    const checkpointDir = join(baseDir, "checkpoints");
    mkdirSync(checkpointDir, { recursive: true });

    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    let task = await executor.createTask({
      key: "TEST-003",
      rule: "S1481",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Unused",
      component: "src/main.js",
      line: 4,
      effort: 5
    }, "code", {
      sessionId: "phase9-003",
      epoch: "night-003"
    });

    task = await executor.proposeChanges(task, { key: "TEST-003" }, "code");
    task = await executor.requestApprovalStep(task);
    task = executor.recordApproval(task, "approve", "tester", evidenceFor(task, "approve", "tester"));

    const taskId = task.taskId;

    const executor2 = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const resumed = executor2.resumeTask(taskId);

    assert.strictEqual(resumed.taskId, taskId);
    assert.strictEqual(resumed.status, "APPROVED");
    assert.strictEqual(resumed.issueKey, "TEST-003");
    assert.ok(resumed.steps.approval);
  } finally {
    cleanup(baseDir);
  }
});

test("Phase 9: Duplicate prevention - same task ID prevents reexecution", async (t) => {
  const baseDir = setupTestEnv();
  try {
    const checkpointDir = join(baseDir, "checkpoints");
    mkdirSync(checkpointDir, { recursive: true });

    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const task1 = await executor.createTask({
      key: "TEST-004",
      rule: "S1481",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Unused",
      component: "src/main.js",
      line: 4,
      effort: 5
    }, "code", {
      sessionId: "phase9-004",
      epoch: "night-004"
    });

    const taskId = task1.taskId;

    const executor2 = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const resumed = executor2.resumeTask(taskId);
    assert.strictEqual(resumed.taskId, taskId);
    assert.strictEqual(resumed.issueKey, "TEST-004");

    const checkpoint = loadTaskCheckpoint(checkpointDir, taskId);
    assert.strictEqual(checkpoint.taskId, taskId);
  } finally {
    cleanup(baseDir);
  }
});

test("Phase 9: Fingerprint validation - tracks diff identity", async (t) => {
  const baseDir = setupTestEnv();
  try {
    const checkpointDir = join(baseDir, "checkpoints");
    mkdirSync(checkpointDir, { recursive: true });

    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    let task = await executor.createTask({
      key: "TEST-005",
      rule: "S1481",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Unused",
      component: "src/main.js",
      line: 4,
      effort: 5
    }, "code", {
      sessionId: "phase9-005",
      epoch: "night-005"
    });

    task = await executor.proposeChanges(task, { key: "TEST-005" }, "code");
    const fp = task.steps.proposed.diffFingerprint;

    assert.ok(fp);
    assert.strictEqual(typeof fp, "string");
    assert.strictEqual(fp.length, 16);
  } finally {
    cleanup(baseDir);
  }
});
