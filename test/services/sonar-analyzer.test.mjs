import test from "node:test";
import assert from "node:assert/strict";
import { waitForAnalysisCompletion } from "../../src/services/sonar-analyzer.mjs";

test("waitForAnalysisCompletion returns immediately on SUCCESS status", async () => {
  const mockFetch = async (url) => {
    return new Response(JSON.stringify({
      tasks: [{
        id: "task-123",
        status: "SUCCESS",
        errorMessage: null,
        warningMessages: []
      }]
    }));
  };

  const config = {
    sonar: {
      url: "http://sonar.test",
      token: "test-token"
    }
  };

  const result = await waitForAnalysisCompletion(config, "task-123", 5000, mockFetch);

  assert.equal(result.completed, true);
  assert.equal(result.status, "SUCCESS");
  assert.equal(result.errorMessage, null);
});

test("waitForAnalysisCompletion returns immediately on FAILED status", async () => {
  const mockFetch = async (url) => {
    return new Response(JSON.stringify({
      tasks: [{
        id: "task-123",
        status: "FAILED",
        errorMessage: "Build failed",
        warningMessages: []
      }]
    }));
  };

  const config = {
    sonar: {
      url: "http://sonar.test",
      token: "test-token"
    }
  };

  const result = await waitForAnalysisCompletion(config, "task-123", 5000, mockFetch);

  assert.equal(result.completed, true);
  assert.equal(result.status, "FAILED");
  assert.equal(result.errorMessage, "Build failed");
});

test("waitForAnalysisCompletion polls until completion", async () => {
  let callCount = 0;

  const mockFetch = async (url) => {
    callCount++;
    // First two calls: PENDING, then SUCCESS
    const status = callCount < 3 ? "PENDING" : "SUCCESS";
    return new Response(JSON.stringify({
      tasks: [{
        id: "task-123",
        status,
        errorMessage: null,
        warningMessages: []
      }]
    }));
  };

  const config = {
    sonar: {
      url: "http://sonar.test",
      token: "test-token"
    }
  };

  const result = await waitForAnalysisCompletion(config, "task-123", 30000, mockFetch);

  assert.equal(result.completed, true);
  assert.equal(result.status, "SUCCESS");
  assert(callCount > 1); // Should have polled multiple times
});

test("waitForAnalysisCompletion times out after max wait", async () => {
  const mockFetch = async (url) => {
    // Always return PENDING
    return new Response(JSON.stringify({
      tasks: [{
        id: "task-123",
        status: "PENDING",
        errorMessage: null,
        warningMessages: []
      }]
    }));
  };

  const config = {
    sonar: {
      url: "http://sonar.test",
      token: "test-token"
    }
  };

  const result = await waitForAnalysisCompletion(config, "task-123", 100, mockFetch);

  assert.equal(result.completed, false);
  assert.match(result.errorMessage, /timeout/i);
});

test("waitForAnalysisCompletion includes warning messages", async () => {
  const mockFetch = async (url) => {
    return new Response(JSON.stringify({
      tasks: [{
        id: "task-123",
        status: "SUCCESS",
        errorMessage: null,
        warningMessages: ["Coverage is below threshold"]
      }]
    }));
  };

  const config = {
    sonar: {
      url: "http://sonar.test",
      token: "test-token"
    }
  };

  const result = await waitForAnalysisCompletion(config, "task-123", 5000, mockFetch);

  assert.equal(result.completed, true);
  assert.equal(result.warningMessages.length, 1);
  assert.equal(result.warningMessages[0], "Coverage is below threshold");
});

test("waitForAnalysisCompletion handles missing configuration", async () => {
  const config = {
    sonar: {}
  };

  try {
    await waitForAnalysisCompletion(config, "task-123", 5000);
    assert.fail("Should have thrown");
  } catch (error) {
    assert.match(error.message, /incomplete/i);
  }
});

test("waitForAnalysisCompletion handles CANCELED status", async () => {
  const mockFetch = async (url) => {
    return new Response(JSON.stringify({
      tasks: [{
        id: "task-123",
        status: "CANCELED",
        errorMessage: null,
        warningMessages: []
      }]
    }));
  };

  const config = {
    sonar: {
      url: "http://sonar.test",
      token: "test-token"
    }
  };

  const result = await waitForAnalysisCompletion(config, "task-123", 5000, mockFetch);

  assert.equal(result.completed, true);
  assert.equal(result.status, "CANCELED");
});
