import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { setupWorktree, getCommitInfo, cleanupWorktree } from "./git-worktree.mjs";
import { createPullRequest, getRepositoryCloneUrl, parseGitHubRepo } from "./github.mjs";
import { briefFor } from "../tirion.mjs";

const execFileAsync = promisify(execFile);

/**
 * Complete Tirion remediation workflow with git-worktree and GitHub PR support
 */

/**
 * Execute a single issue remediation with Tirion
 * @param {Object} issue - SonarQube issue
 * @param {Object} context - { epoch, gateStatus, reason }
 * @param {Object} config - { github: { repo }, tirion?: { command, args } }
 * @returns {Promise<{key: string, status: string, pr?: {url, number}, error?: string}>}
 */
export async function remediateIssue(issue, context, config) {
  if (!config.github?.repo) {
    throw new Error("GitHub repository configuration required");
  }

  // A missing command used to skip the agent silently and end as "no_changes", which read as success.
  if (!config.tirion?.command) {
    return {
      key: issue.key,
      status: "failed",
      error: "CONFIG_MISSING: TIRION_COMMAND is not configured"
    };
  }

  const repoInfo = parseGitHubRepo(config.github.repo);
  const briefContent = briefFor(issue, context);

  try {
    // 1. Setup isolated worktree
    const { worktreePath, branchName, mainCheckout } = await setupWorktree(
      { github: { repo: config.github.repo } },
      issue,
      context.epoch
    );

    // 2. Invoke Tirion with brief
    let tirionExitCode = 0;
    let tirionError = null;

    if (config.tirion?.command) {
      try {
        const briefPath = join(worktreePath, ".tirion-brief.md");
        // Write brief to worktree
        const { writeFileSync } = await import("node:fs");
        writeFileSync(briefPath, briefContent);

        // Build command args
        const args = (config.tirion.args || ["{brief}"]).map(arg =>
          arg
            .replace("{brief}", briefPath)
            .replace("{repo}", worktreePath)
            .replace("{issue}", issue.key)
        );

        // Run Tirion
        try {
          await execFileAsync(config.tirion.command, args, {
            timeout: 10 * 60 * 1000, // 10 minutes
            cwd: worktreePath,
            encoding: "utf-8"
          });
        } catch (error) {
          tirionExitCode = error.code || 1;
          tirionError = error.message;
          if (tirionExitCode === 1) {
            // Tirion declined (not an error)
            return {
              key: issue.key,
              status: "tirion_declined",
              reason: "Issue not safe to fix mechanically"
            };
          }
        }
      } catch (error) {
        return {
          key: issue.key,
          status: "failed",
          error: `Tirion invocation failed: ${error.message}`
        };
      }
    }

    // 3. Check if changes were made
    try {
      const commitInfo = await getCommitInfo(worktreePath, "main");
      
      if (!commitInfo.files || commitInfo.files.length === 0) {
        // No changes made
        await cleanupWorktree(worktreePath, mainCheckout);
        return {
          key: issue.key,
          status: "no_changes",
          reason: "Tirion did not make any changes"
        };
      }

      // 4. Create GitHub PR
      const pr = await createPullRequest(
        repoInfo,
        branchName,
        `Fix SonarQube ${issue.key}: ${issue.rule}`,
        briefContent,
        "main",
        true // draft
      );

      // 5. Cleanup worktree
      await cleanupWorktree(worktreePath, mainCheckout);

      return {
        key: issue.key,
        status: "success",
        pr: {
          url: pr.url,
          number: pr.number,
          state: pr.state
        },
        changes: {
          files: commitInfo.files,
          additions: commitInfo.additions,
          deletions: commitInfo.deletions
        }
      };
    } catch (error) {
      // Cleanup on error
      try {
        await cleanupWorktree(worktreePath, mainCheckout);
      } catch (cleanupError) {
        // Suppress cleanup errors
      }
      
      return {
        key: issue.key,
        status: "failed",
        error: `Remediation failed: ${error.message}`
      };
    }
  } catch (error) {
    return {
      key: issue.key,
      status: "failed",
      error: `Workflow setup failed: ${error.message}`
    };
  }
}

/**
 * Remediate multiple issues in parallel (with controlled concurrency)
 * @param {Array} issues - SonarQube issues
 * @param {Object} context - { epoch, gateStatus }
 * @param {Object} config - { github: { repo }, tirion?: { command, args } }
 * @param {number} [concurrency=2] - Number of parallel remediations
 * @returns {Promise<Array>} - Results for each issue
 */
export async function remediateIssuesSerial(issues, context, config) {
  const results = [];
  
  for (const issue of issues) {
    const reason = `Picked by triager for remediation`;
    const result = await remediateIssue(issue, { ...context, reason }, config);
    results.push(result);
  }
  
  return results;
}
