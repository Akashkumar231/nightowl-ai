import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { fetchOpenIssues, fetchQualityGate } from "../sonar.mjs";
import { waitForAnalysisCompletion } from "./sonar-analyzer.mjs";

const execFileAsync = promisify(execFile);

/** Reads the CE task id the scanner wrote (.scannerwork/report-task.txt). */
export function readCeTaskId(worktreePath, { readFile = readFileSync, exists = existsSync } = {}) {
  const file = join(worktreePath, ".scannerwork", "report-task.txt");
  if (!exists(file)) return undefined;
  const line = String(readFile(file, "utf8")).split(/\r?\n/).find((entry) => entry.startsWith("ceTaskId="));
  return line ? line.slice("ceTaskId=".length).trim() : undefined;
}

/** A rescan failure the caller can tell apart: SCANNER_UNAVAILABLE means the scanner is not installed. */
class RescanError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

/**
 * The independent verifier. `rescan({ worktreePath, issue })` runs the SonarCloud scanner on the changed
 * worktree under a branch name of its own, waits for the analysis task to finish, then reads the issues
 * and quality gate of that branch. The scanner token is passed through the environment only.
 */
export function createSonarRescanService(config, { exec = execFileAsync, fetchImpl = fetch, readTaskId = readCeTaskId, wait = waitForAnalysisCompletion } = {}) {
  return {
    async rescan({ worktreePath, issue }) {
      const sonar = config.sonar ?? {};
      if (!sonar.url || !sonar.token || !sonar.projectKey) {
        throw new RescanError("SONAR_NOT_CONFIGURED", "SONAR_URL, SONAR_TOKEN and SONAR_PROJECT_KEY are required to rescan");
      }
      const branch = `nightowl-verify-${String(issue.key).replace(/[^A-Za-z0-9._-]+/g, "-")}`;
      const args = [
        `-Dsonar.host.url=${sonar.url}`,
        `-Dsonar.projectKey=${sonar.projectKey}`,
        `-Dsonar.projectBaseDir=${worktreePath}`,
        `-Dsonar.branch.name=${branch}`,
        ...(sonar.organization ? [`-Dsonar.organization=${sonar.organization}`] : [])
      ];
      try {
        await exec(config.verification?.scannerCommand ?? "sonar-scanner", args, {
          cwd: worktreePath,
          timeout: config.verification?.analysisTimeoutMs ?? 600_000,
          encoding: "utf-8",
          maxBuffer: 50 * 1024 * 1024,
          env: { ...process.env, SONAR_TOKEN: sonar.token }
        });
      } catch (error) {
        if (error.code === "ENOENT") {
          throw new RescanError("SCANNER_UNAVAILABLE", "the SonarCloud scanner command was not found on this machine");
        }
        throw new RescanError("SCAN_FAILED", String(error.message).split("\n")[0].replace(sonar.token, "***"));
      }
      const taskId = readTaskId(worktreePath);
      if (!taskId) throw new RescanError("SCAN_FAILED", "the scanner did not report an analysis task id");
      const analysis = await wait(config, taskId, config.verification?.analysisTimeoutMs ?? 600_000, fetchImpl);
      if (!analysis.completed || analysis.status !== "SUCCESS") {
        throw new RescanError("ANALYSIS_NOT_COMPLETED", `SonarCloud analysis ${analysis.status ?? "timed out"}: ${analysis.errorMessage ?? ""}`);
      }
      const branchSonar = { ...sonar, branch };
      const [issues, gate] = await Promise.all([fetchOpenIssues(branchSonar, fetchImpl), fetchQualityGate(branchSonar, fetchImpl)]);
      return { issues, gateStatus: gate.status, taskId };
    }
  };
}
