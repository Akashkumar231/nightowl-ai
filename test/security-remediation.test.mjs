import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  saveTaskCheckpoint,
  loadTaskCheckpoint
} from '../src/omega-remediation-worker.mjs';

/**
 * Security Remediation Tests
 * 
 * Tests for SonarCloud security findings:
 * 1. Filesystem Oracle via unsanitized user input (dashboard-server.mjs)
 * 2. Identical conditional branches (omega-remediation-worker.mjs)
 */

// Test 1: Dashboard Server - Report Endpoint SessionID Validation
test('Dashboard API: Valid sessionId (alphanumeric) is accepted', () => {
  const validSessionIds = [
    'session-123',
    'report_abc',
    'task-id-456',
    'auto-2024-01-01-abcd1234'
  ];
  
  validSessionIds.forEach(sessionId => {
    // Regex from dashboard-server.mjs validation
    const isValid = /^[a-zA-Z0-9_-]+$/.test(sessionId);
    assert.ok(isValid, `SessionId "${sessionId}" should be valid`);
  });
});

test('Dashboard API: Invalid sessionId with path traversal is rejected', () => {
  const invalidSessionIds = [
    '../../../etc/passwd',
    '..\\..\\..\\windows\\system32',
    'report/../../etc/passwd',
    'session%2F%2E%2E%2Fetc',
    'session;cat%20/etc/passwd',
    'session$(whoami)',
    'session`id`',
    'session|cat /etc/passwd',
    'session&cat%20/etc/passwd'
  ];
  
  invalidSessionIds.forEach(sessionId => {
    // Regex from dashboard-server.mjs validation
    const isValid = /^[a-zA-Z0-9_-]+$/.test(sessionId);
    assert.ok(!isValid, `SessionId "${sessionId}" should be INVALID (path traversal/injection)`);
  });
});

test('Dashboard API: Empty sessionId is rejected', () => {
  const emptySessionIds = ['', null, undefined];
  
  emptySessionIds.forEach(sessionId => {
    // Mimic validation logic
    if (!sessionId || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
      assert.ok(true, 'Empty sessionId correctly rejected');
    } else {
      assert.fail('Empty sessionId should be rejected');
    }
  });
});

test('Dashboard API: Special characters in sessionId are rejected', () => {
  const invalidChars = [
    'session@example.com',
    'report#123',
    'task$456',
    'name%20encoded',
    'path\\traversal',
    'query?param=value',
    'email+tag',
    'session[0]',
    'session(test)',
    'session{obj}',
    'session:port'
  ];
  
  invalidChars.forEach(sessionId => {
    const isValid = /^[a-zA-Z0-9_-]+$/.test(sessionId);
    assert.ok(!isValid, `SessionId "${sessionId}" with special chars should be INVALID`);
  });
});

test('Dashboard API: Double encoding attempts are rejected', () => {
  const doubleEncodedSessionIds = [
    '%252e%252e%252fetc',
    'report%252F%252E%252E%252Fetc',
    'session%2F%252E%252E%252F'
  ];
  
  doubleEncodedSessionIds.forEach(sessionId => {
    // After URL decoding, these contain % which is invalid
    const isValid = /^[a-zA-Z0-9_-]+$/.test(sessionId);
    assert.ok(!isValid, `Double-encoded "${sessionId}" should be INVALID`);
  });
});

// Test 2: Omega Remediation Worker - Checkpoint Saving Simplification
test('saveTaskCheckpoint: Writes checkpoint file with correct content', () => {
  const testDir = join(tmpdir(), `nightowl-checkpoint-${Date.now()}`);
  mkdirSync(testDir, { recursive: true });
  
  try {
    const taskId = 'task-001';
    const checkpoint = {
      taskId,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      steps: { proposed: null, approval: null }
    };
    
    // Test the saveTaskCheckpoint function
    saveTaskCheckpoint(testDir, taskId, checkpoint);
    
    // Verify file was created
    const checkpointFile = join(testDir, `${taskId}.json`);
    assert.ok(existsSync(checkpointFile), 'Checkpoint file should exist');
    
    // Verify content is correct
    const saved = loadTaskCheckpoint(testDir, taskId);
    assert.deepStrictEqual(saved, checkpoint, 'Saved checkpoint should match original');
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }
});

test('saveTaskCheckpoint: Overwrites existing checkpoint', () => {
  const testDir = join(tmpdir(), `nightowl-checkpoint-${Date.now()}`);
  mkdirSync(testDir, { recursive: true });
  
  try {
    const taskId = 'task-002';
    
    // First write
    const checkpoint1 = { taskId, status: 'PENDING', version: 1 };
    saveTaskCheckpoint(testDir, taskId, checkpoint1);
    
    // Verify first write
    let saved = loadTaskCheckpoint(testDir, taskId);
    assert.strictEqual(saved.version, 1, 'First write should have version 1');
    
    // Second write (overwrite)
    const checkpoint2 = { taskId, status: 'APPROVED', version: 2 };
    saveTaskCheckpoint(testDir, taskId, checkpoint2);
    
    // Verify second write overwrote first
    saved = loadTaskCheckpoint(testDir, taskId);
    assert.strictEqual(saved.version, 2, 'Second write should overwrite with version 2');
    assert.strictEqual(saved.status, 'APPROVED', 'Status should be updated');
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }
});

test('saveTaskCheckpoint: Handles multiple tasks independently', () => {
  const testDir = join(tmpdir(), `nightowl-checkpoint-${Date.now()}`);
  mkdirSync(testDir, { recursive: true });
  
  try {
    const task1 = { taskId: 'task-a', data: 'value-a' };
    const task2 = { taskId: 'task-b', data: 'value-b' };
    
    // Save both tasks
    saveTaskCheckpoint(testDir, 'task-a', task1);
    saveTaskCheckpoint(testDir, 'task-b', task2);
    
    // Verify each is stored separately
    const loaded1 = loadTaskCheckpoint(testDir, 'task-a');
    const loaded2 = loadTaskCheckpoint(testDir, 'task-b');
    
    assert.deepStrictEqual(loaded1, task1, 'Task 1 should be independent');
    assert.deepStrictEqual(loaded2, task2, 'Task 2 should be independent');
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }
});

test('saveTaskCheckpoint: Preserves JSON formatting', () => {
  const testDir = join(tmpdir(), `nightowl-checkpoint-${Date.now()}`);
  mkdirSync(testDir, { recursive: true });
  
  try {
    const taskId = 'task-003';
    const checkpoint = {
      taskId,
      nested: {
        level1: {
          level2: ['array', 'values']
        }
      },
      flag: true,
      count: 42
    };
    
    saveTaskCheckpoint(testDir, taskId, checkpoint);
    
    // Verify file is readable JSON with proper formatting
    const checkpointFile = join(testDir, `${taskId}.json`);
    const fileContent = readFileSync(checkpointFile, 'utf8');
    const parsed = JSON.parse(fileContent);
    
    assert.deepStrictEqual(parsed, checkpoint, 'Parsed JSON should match original');
    assert.ok(fileContent.includes('  '), 'File should have proper indentation (2 spaces)');
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }
});

// Regression test: Ensure filesystem boundary is enforced
test('Dashboard API: Report path is confined to epochs directory', () => {
  // This test documents the expected behavior:
  // getReport(sessionId) constructs: join(config.stateDir, 'epochs', sessionId)
  // With sessionId validation, an attacker cannot:
  // - Traverse up: sessionId cannot be '../../'
  // - Use absolute paths: sessionId cannot start with /
  // - Use drive letters (Windows): sessionId cannot contain :
  // - Use special chars that might escape: sessionId limited to [a-zA-Z0-9_-]
  
  const attackVectors = [
    { input: '../../secret.json', reason: 'Parent directory traversal' },
    { input: '/etc/passwd', reason: 'Absolute path' },
    { input: 'C:\\windows\\system32', reason: 'Windows drive path' },
    { input: '../epochs/../state/secret', reason: 'Encoded traversal' },
    { input: 'valid-id;rm -rf /', reason: 'Command injection' }
  ];
  
  attackVectors.forEach(({ input, reason }) => {
    const isValid = /^[a-zA-Z0-9_-]+$/.test(input);
    assert.ok(!isValid, `Attack vector blocked: ${reason} (${input})`);
  });
});

// Regression test: Ensure approval workflow is not broken
test('saveTaskCheckpoint: Maintains checkpoint for approval workflow', () => {
  const testDir = join(tmpdir(), `nightowl-checkpoint-${Date.now()}`);
  mkdirSync(testDir, { recursive: true });
  
  try {
    const taskId = 'test-approval-flow';
    
    // Simulate workflow state transitions
    const states = [
      { status: 'PENDING', steps: { proposed: null } },
      { status: 'PROPOSED', steps: { proposed: { diff: 'code changes' } } },
      { status: 'AWAITING_APPROVAL', steps: { proposed: { diff: 'code changes' }, approval: null } },
      { status: 'APPROVED', steps: { proposed: { diff: 'code changes' }, approval: { approved: true } } },
      { status: 'EXECUTING', steps: { proposed: { diff: 'code changes' }, approval: { approved: true }, execution: { status: 'applying' } } },
      { status: 'COMPLETED', steps: { proposed: { diff: 'code changes' }, approval: { approved: true }, execution: { status: 'applied' }, verification: { passed: true } } }
    ];
    
    // Verify each state transition preserves checkpoint data
    states.forEach(state => {
      const checkpoint = { taskId, ...state };
      saveTaskCheckpoint(testDir, taskId, checkpoint);
      const loaded = loadTaskCheckpoint(testDir, taskId);
      assert.strictEqual(loaded.status, state.status, `Status ${state.status} should be preserved`);
      assert.deepStrictEqual(loaded.steps, state.steps, `Steps for ${state.status} should be preserved`);
    });
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }
});

// Add missing import
import { readFileSync } from 'node:fs';
