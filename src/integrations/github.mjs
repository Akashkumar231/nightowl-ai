import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * GitHub integration for NightOwl AI
 * Uses GitHub CLI (gh) for safe, authenticated operations
 * Never performs auto-merge; human approval required
 */

/**
 * Parse GitHub repository URL/identifier
 * @param {string} repoIdentifier - Format: "owner/repo" or full URL
 * @returns {{owner: string, repo: string}}
 * @throws {Error} If format is invalid
 */
export function parseGitHubRepo(repoIdentifier) {
  if (!repoIdentifier) {
    throw new Error("GitHub repository identifier required");
  }

  // Handle format: owner/repo
  if (repoIdentifier.includes("/") && !repoIdentifier.includes("://")) {
    const parts = repoIdentifier.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error(`Invalid repository format: ${repoIdentifier}. Use: owner/repo`);
    }
    return { owner: parts[0], repo: parts[1] };
  }

  // Handle full GitHub URL
  if (repoIdentifier.startsWith("https://github.com/")) {
    const match = repoIdentifier.match(
      /https:\/\/github\.com\/([^/]+)\/([^/.]+)(\.git)?$/
    );
    if (!match) {
      throw new Error(`Invalid GitHub URL: ${repoIdentifier}`);
    }
    // Strip .git suffix if present
    let repo = match[2];
    if (repo.endsWith(".git")) {
      repo = repo.slice(0, -4);
    }
    return { owner: match[1], repo };
  }

  throw new Error(
    `Unsupported repository format: ${repoIdentifier}. Use: owner/repo or full URL`
  );
}

/**
 * Create a pull request for fixes
 * @param {{owner: string, repo: string}} repoInfo - Repository information
 * @param {string} branchName - Source branch (e.g., fix/sonarqube-AX-001)
 * @param {string} title - PR title
 * @param {string} body - PR description (markdown)
 * @param {string} [baseBranch="main"] - Target branch
 * @param {boolean} [isDraft=true] - Start as draft
 * @returns {Promise<{url: string, number: number, state: string}>}
 * @throws {Error} If PR creation fails
 */
export async function createPullRequest(
  repoInfo,
  branchName,
  title,
  body,
  baseBranch = "main",
  isDraft = true,
  { exec = execFileAsync } = {}
) {
  if (!branchName || !title || !body) {
    throw new Error("branchName, title, and body are required");
  }

  const { owner, repo } = repoInfo;
  const repoPath = `${owner}/${repo}`;

  try {
    // Check if gh CLI is available
    await exec("gh", ["--version"], { stdio: "ignore" });
  } catch (error) {
    throw new Error("GitHub CLI (gh) not found. Install from https://cli.github.com/");
  }

  try {
    const { stdout } = await exec("gh", [
      "pr",
      "create",
      "--repo",
      repoPath,
      "--head",
      branchName,
      "--base",
      baseBranch,
      "--title",
      title,
      "--body",
      body,
      isDraft ? "--draft" : ""
    ].filter(arg => arg !== ""), {
      timeout: 30000,
      encoding: "utf-8"
    });

    // `gh pr create` has no --json: it prints the new pull request's URL as its last line.
    const url = String(stdout).trim().split("\n").pop().trim();
    const match = /\/pull\/(\d+)/.exec(url);
    if (!match) throw new Error(`PR creation failed: no pull request URL in gh output`);
    return { url, number: Number(match[1]), state: isDraft ? "DRAFT" : "OPEN" };
  } catch (error) {
    // Extract meaningful error message from gh CLI
    const message = error.stderr || error.message;
    if (message.includes("already exists")) {
      throw new Error(`PR branch already exists. Use different branch name.`);
    }
    if (message.includes("403") || message.includes("permission")) {
      throw new Error(`GitHub permission denied. Check GITHUB_TOKEN and repo access.`);
    }
    if (message.includes("404") || message.includes("not found")) {
      throw new Error(`Repository not found: ${owner}/${repo}`);
    }
    throw new Error(`PR creation failed: ${message.split('\n')[0]}`);
  }
}

/**
 * The most recent pull request (any state) whose head is `branchName`, or null. Used on resume so a
 * pull request that already exists is not created twice.
 */
export async function findPullRequest(repoInfo, branchName, { exec = execFileAsync } = {}) {
  const { stdout } = await exec(
    "gh",
    ["pr", "list", "--repo", `${repoInfo.owner}/${repoInfo.repo}`, "--head", branchName, "--state", "all", "--json", "url,number,state", "--limit", "1"],
    { timeout: 30000, encoding: "utf-8" }
  );
  const list = JSON.parse(String(stdout).trim() || "[]");
  return list[0] ?? null;
}

/**
 * Get PR status and check results
 * @param {{owner: string, repo: string}} repoInfo - Repository information
 * @param {number} prNumber - PR number
 * @returns {Promise<{state: string, checks: {status: string, conclusion?: string}[], reviews: {state: string}[]}>}
 * @throws {Error} If PR lookup fails
 */
export async function getPullRequestStatus(repoInfo, prNumber) {
  if (!Number.isInteger(prNumber) || prNumber < 1) {
    throw new Error("PR number must be a positive integer");
  }

  const { owner, repo } = repoInfo;
  const repoPath = `${owner}/${repo}`;

  try {
    const { stdout } = await execFileAsync("gh", [
      "pr",
      "view",
      prNumber.toString(),
      "--repo",
      repoPath,
      "--json",
      "state,statusCheckRollup,reviews"
    ], {
      timeout: 10000,
      encoding: "utf-8"
    });

    const result = JSON.parse(stdout);
    return {
      state: result.state || "UNKNOWN",
      checks: (result.statusCheckRollup || []).map(check => ({
        status: check.status || "UNKNOWN",
        conclusion: check.conclusion
      })),
      reviews: (result.reviews || []).map(review => ({
        state: review.state || "UNKNOWN"
      }))
    };
  } catch (error) {
    const message = error.stderr || error.message;
    if (message.includes("not found")) {
      throw new Error(`PR #${prNumber} not found in ${repoPath}`);
    }
    throw new Error(`Failed to get PR status: ${message.split('\n')[0]}`);
  }
}

/**
 * Validate that GitHub is properly configured
 * @param {string} [token] - Optional explicit GitHub token
 * @returns {Promise<{authenticated: boolean, user?: string}>}
 */
export async function validateGitHubSetup(token) {
  try {
    const { stdout } = await execFileAsync("gh", ["auth", "status", "--json", "login"], {
      timeout: 5000,
      encoding: "utf-8",
      env: token ? { ...process.env, GH_TOKEN: token } : process.env
    });

    const result = JSON.parse(stdout);
    return {
      authenticated: true,
      user: result.login
    };
  } catch (error) {
    return {
      authenticated: false,
      error: "GitHub CLI not authenticated. Run: gh auth login"
    };
  }
}

/**
 * Get the HTTPS clone URL for a repository
 * @param {{owner: string, repo: string}} repoInfo - Repository information
 * @returns {string}
 */
export function getRepositoryCloneUrl(repoInfo) {
  const { owner, repo } = repoInfo;
  return `https://github.com/${owner}/${repo}.git`;
}
