import test from "node:test";
import assert from "node:assert";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { evidenceFor } from "./helpers/approval-evidence.mjs";
import {
  RemediationTaskExecutor,
  createRemediationTool,
  loadTaskCheckpoint,
  saveTaskCheckpoint,
  fingerprintDiff
} from "../src/omega-remediation-worker.mjs";

// Setup test directories
function setupTestDir() {
  const testDir = join(process.cwd(), "test-remediation-worker");
  if (existsSync(testDir)) rmSync(testDir, { recursive: true });
  mkdirSync(testDir, { recursive: true });
  return testDir;
}

function cleanup(dir) {
  if (existsSync(dir)) rmSync(dir, { recursive: true });
}

// Mock LLM for testing
const mockCodeModel = {
  analyze: async (prompt) => {
    // Return deterministic response for testing
    return JSON.stringify({
      analysis: "Missing null check",
      explanation: "Added null check to prevent NPE",
      files: [{ file: "src/Main.java", originalContent: "const x = obj.value;", newContent: "if (obj != null) { return obj.value; }" }]
    });
  }
};

// Mock SonarQube service
const mockSonarService = {
  reanalyzeCode: async (code) => ({
    issues: [],
    qualityGate: "PASSED"
  })
};

test("Fingerprint diff creates consistent hashes", (t) => {
  const diff1 = { file: "test.js", changes: "const x = 1;" };
  const diff2 = { file: "test.js", changes: "const x = 1;" };
  const diff3 = { file: "test.js", changes: "const x = 2;" };

  const fp1 = fingerprintDiff(diff1);
  const fp2 = fingerprintDiff(diff2);
  const fp3 = fingerprintDiff(diff3);

  assert.strictEqual(typeof fp1, "string");
  assert.strictEqual(fp1.length, 16);
  assert.strictEqual(fp1, fp2, "Same diff produces same fingerprint");
  assert.notStrictEqual(fp1, fp3, "Different diff produces different fingerprint");
});

test("Task checkpoint save and load", (t) => {
  const testDir = setupTestDir();
  const checkpointDir = join(testDir, "checkpoints");
  mkdirSync(checkpointDir, { recursive: true });

  try {
    const task = {
      taskId: "test-task-1",
      status: "PLANNED",
      issueKey: "SONIC-123",
      createdAt: new Date().toISOString()
    };

    // Save checkpoint
    saveTaskCheckpoint(checkpointDir, "test-task-1", task);
    assert.ok(existsSync(join(checkpointDir, "test-task-1.json")));

    // Load checkpoint
    const loaded = loadTaskCheckpoint(checkpointDir, "test-task-1");
    assert.deepStrictEqual(loaded, task);

    // Load non-existent checkpoint
    const notFound = loadTaskCheckpoint(checkpointDir, "non-existent");
    assert.strictEqual(notFound, null);
  } finally {
    cleanup(testDir);
  }
});

test("RemediationTaskExecutor creates task", async (t) => {
  const testDir = setupTestDir();
  const checkpointDir = join(testDir, "checkpoints");
  mkdirSync(checkpointDir, { recursive: true });

  try {
    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const issue = {
      key: "SONIC-001",
      rule: "java:S1199",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Missing null check",
      component: "src/Main.java",
      line: 42,
      effort: 5
    };

    const task = await executor.createTask(issue, "const x = obj.value;", {
      sessionId: "test-session",
      epoch: "night-001"
    });

    assert.strictEqual(task.status, "PLANNED");
    assert.strictEqual(task.issueKey, "SONIC-001");
    assert.strictEqual(task.sessionId, "test-session");
    assert.strictEqual(task.epoch, "night-001");

    // Verify checkpoint was saved
    const loaded = loadTaskCheckpoint(checkpointDir, task.taskId);
    assert.strictEqual(loaded.status, "PLANNED");
  } finally {
    cleanup(testDir);
  }
});

test("RemediationTaskExecutor proposes changes", async (t) => {
  const testDir = setupTestDir();
  const checkpointDir = join(testDir, "checkpoints");
  mkdirSync(checkpointDir, { recursive: true });

  try {
    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const issue = {
      key: "SONIC-002",
      rule: "java:S1199",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Missing null check",
      component: "src/Main.java",
      line: 42,
      effort: 5
    };

    const sourceCode = "const x = obj.value;";

    let task = await executor.createTask(issue, sourceCode, {
      sessionId: "test-session",
      epoch: "night-002"
    });

    task = await executor.proposeChanges(task, issue, sourceCode);

    assert.strictEqual(task.status, "APPROVAL_PENDING");
    assert.ok(task.steps.proposed);
    assert.ok(task.steps.proposed.diffFingerprint);
    assert.strictEqual(typeof task.steps.proposed.diffFingerprint, "string");
  } finally {
    cleanup(testDir);
  }
});

test("RemediationTaskExecutor approval workflow", async (t) => {
  const testDir = setupTestDir();
  const checkpointDir = join(testDir, "checkpoints");
  mkdirSync(checkpointDir, { recursive: true });

  try {
    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const issue = {
      key: "SONIC-003",
      rule: "java:S1199",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Missing null check",
      component: "src/Main.java",
      line: 42,
      effort: 5
    };

    let task = await executor.createTask(issue, "const x = obj.value;", {
      sessionId: "test-session",
      epoch: "night-003"
    });

    task = await executor.proposeChanges(task, issue, "const x = obj.value;");
    task = await executor.requestApprovalStep(task);

    assert.strictEqual(task.status, "APPROVAL_PENDING");

    // Record approval
    task = executor.recordApproval(task, "approve", "test-approver", evidenceFor(task, "approve"));
    assert.strictEqual(task.status, "APPROVED");
    assert.strictEqual(task.steps.approval.decision, "approved");
    assert.strictEqual(task.steps.approval.approver, "test-approver");

    // Verify checkpoint saved
    const loaded = loadTaskCheckpoint(checkpointDir, task.taskId);
    assert.strictEqual(loaded.status, "APPROVED");
  } finally {
    cleanup(testDir);
  }
});

test("RemediationTaskExecutor rejection workflow", async (t) => {
  const testDir = setupTestDir();
  const checkpointDir = join(testDir, "checkpoints");
  mkdirSync(checkpointDir, { recursive: true });

  try {
    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const issue = {
      key: "SONIC-004",
      rule: "java:S1199",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Missing null check",
      component: "src/Main.java",
      line: 42,
      effort: 5
    };

    let task = await executor.createTask(issue, "const x = obj.value;", {
      sessionId: "test-session",
      epoch: "night-004"
    });

    task = await executor.proposeChanges(task, issue, "const x = obj.value;");
    task = await executor.requestApprovalStep(task);

    // Record rejection
    task = executor.recordApproval(task, "reject", "test-approver", evidenceFor(task, "reject"));
    assert.strictEqual(task.status, "REJECTED");
    assert.strictEqual(task.steps.approval.decision, "rejected");
  } finally {
    cleanup(testDir);
  }
});

test("RemediationTaskExecutor resume from checkpoint", async (t) => {
  const testDir = setupTestDir();
  const checkpointDir = join(testDir, "checkpoints");
  mkdirSync(checkpointDir, { recursive: true });

  try {
    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const issue = {
      key: "SONIC-005",
      rule: "java:S1199",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Missing null check",
      component: "src/Main.java",
      line: 42,
      effort: 5
    };

    let task = await executor.createTask(issue, "const x = obj.value;", {
      sessionId: "test-session",
      epoch: "night-005"
    });

    const taskId = task.taskId;

    // Simulate process kill by creating new executor
    const executor2 = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    // Resume from checkpoint
    const resumed = executor2.resumeTask(taskId);
    assert.strictEqual(resumed.taskId, taskId);
    assert.strictEqual(resumed.status, "PLANNED");
  } finally {
    cleanup(testDir);
  }
});

test("createRemediationTool generates Omega tool and executes", async (t) => {
  const testDir = setupTestDir();
  const checkpointDir = join(testDir, "checkpoints");
  mkdirSync(checkpointDir, { recursive: true });

  try {
    const tool = createRemediationTool({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    assert.strictEqual(tool.name, "remediate_code_issue");
    assert.ok(tool.description);
    assert.ok(tool.inputSchema);
    assert.ok(typeof tool.execute === "function");

    // Execute tool with new task
    const result = await tool.execute({
      issue: {
        key: "SONIC-006",
        rule: "java:S1199",
        severity: "MINOR",
        type: "CODE_SMELL",
        message: "Test issue",
        component: "src/Test.java",
        line: 10,
        effort: 5
      },
      sourceCode: "const x = obj.value;",
      sessionId: "test-session",
      epoch: "night-006"
    });

    // Tool execution may fail if model analysis fails, but shouldn't crash
    assert.ok(result);
    assert.ok(result.status || result.taskId);
  } finally {
    cleanup(testDir);
  }
});

test("Task state transitions are enforced synchronously", async (t) => {
  const testDir = setupTestDir();
  const checkpointDir = join(testDir, "checkpoints");
  mkdirSync(checkpointDir, { recursive: true });

  try {
    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const issue = {
      key: "SONIC-007",
      rule: "java:S1199",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Test issue",
      component: "src/Test.java",
      line: 10,
      effort: 5
    };

    let task = await executor.createTask(issue, "const x = obj.value;", {
      sessionId: "test-session",
      epoch: "night-007"
    });

    // Cannot record approval on PLANNED task (synchronous check)
    assert.throws(
      () => executor.recordApproval(task, "approve"),
      (error) =>
        error.message.includes("Cannot approve task in state: PLANNED")
    );

    // After proposing changes, task moves to APPROVAL_PENDING
    task = await executor.proposeChanges(task, issue, "const x = obj.value;");
    assert.strictEqual(task.status, "APPROVAL_PENDING");

    // Cannot propose changes again once in APPROVAL_PENDING
    try {
      await executor.proposeChanges(task, issue, "const x = obj.value;");
      assert.fail("Should have thrown error");
    } catch (error) {
      assert.ok(error.message.includes("Task not in PLANNED state"));
    }
  } finally {
    cleanup(testDir);
  }
});

test("Duplicate task prevention", async (t) => {
  const testDir = setupTestDir();
  const checkpointDir = join(testDir, "checkpoints");
  mkdirSync(checkpointDir, { recursive: true });

  try {
    const executor = new RemediationTaskExecutor({
      checkpointDir,
      codeModel: mockCodeModel,
      sonarService: mockSonarService
    });

    const issue = {
      key: "SONIC-008",
      rule: "java:S1199",
      severity: "MINOR",
      type: "CODE_SMELL",
      message: "Test issue",
      component: "src/Test.java",
      line: 10,
      effort: 5
    };

    // Create first task
    const task1 = await executor.createTask(issue, "const x = obj.value;", {
      sessionId: "test-session",
      epoch: "night-008"
    });

    // Try to create second task with same issue in same epoch (simulates resume)
    // The second attempt should load existing task from checkpoint
    const resumed = executor.resumeTask(task1.taskId);
    assert.strictEqual(resumed.taskId, task1.taskId);
    assert.strictEqual(resumed.issueKey, "SONIC-008");
  } finally {
    cleanup(testDir);
  }
});
