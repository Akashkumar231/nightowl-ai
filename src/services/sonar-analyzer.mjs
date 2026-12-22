/**
 * SonarQube analysis triggering and polling
 * Triggers a fresh analysis of the target repository and waits for completion
 */

const ANALYSIS_CHECK_INTERVAL_MS = 5000; // Check every 5 seconds
const MAX_ANALYSIS_WAIT_MS = 300000; // Max 5 minutes to wait for analysis

/**
 * Wait for a SonarQube analysis to complete
 * Returns the analysis result when complete, or null if timeout
 */
export async function waitForAnalysisCompletion(config, taskId, timeoutMs = MAX_ANALYSIS_WAIT_MS, fetchImpl = fetch) {
  if (!config?.sonar?.url || !config?.sonar?.token) {
    throw new Error("SonarQube configuration incomplete");
  }

  const startTime = Date.now();
  const deadline = startTime + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const result = await checkAnalysisStatus(config, taskId, fetchImpl);

      if (result.completed) {
        return {
          taskId,
          completed: true,
          status: result.status,
          errorMessage: result.errorMessage || null,
          warningMessages: result.warningMessages || []
        };
      }

      // Still running, wait before checking again
      await new Promise(resolve => setTimeout(resolve, ANALYSIS_CHECK_INTERVAL_MS));
    } catch (error) {
      // Log error but keep retrying
      console.warn(`Error checking analysis status: ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, ANALYSIS_CHECK_INTERVAL_MS));
    }
  }

  return {
    taskId,
    completed: false,
    status: null,
    errorMessage: "Analysis polling timeout",
    timedOutAfterMs: timeoutMs
  };
}

/**
 * Check the status of a SonarQube analysis task
 */
async function checkAnalysisStatus(config, taskId, fetchImpl) {
  const url = new URL(`${config.sonar.url}/api/ce/task`);
  url.searchParams.set("id", taskId);

  const headers = {
    Accept: "application/json",
    Authorization: `Basic ${Buffer.from(`${config.sonar.token}:`).toString("base64")}`
  };

  const response = await fetchImpl(url, { headers });

  if (!response.ok) {
    throw new Error(`SonarQube analysis status check failed: HTTP ${response.status}`);
  }

  const body = await response.json();
  const task = body.task ?? body.tasks?.[0];

  if (!task) {
    throw new Error("Task not found in SonarQube response");
  }

  return {
    completed: task.status === "SUCCESS" || task.status === "FAILED" || task.status === "CANCELED",
    status: task.status,
    errorMessage: task.errorMessage,
    warningMessages: task.warningMessages
  };
}

/**
 * Mock analysis for offline/fixture testing
 */
export function createMockAnalyzer() {
  return {
    async triggerAnalysis(projectKey) {
      return {
        taskId: `mock-analysis-${projectKey}-${Date.now()}`,
        startedAt: new Date().toISOString()
      };
    },

    async waitForCompletion(taskId) {
      // Simulate a quick analysis completion
      return {
        taskId,
        completed: true,
        status: "SUCCESS",
        errorMessage: null,
        warningMessages: []
      };
    }
  };
}
