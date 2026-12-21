/**
 * Shared interfaces for GitHub integration
 * All paths are absolute; NightOwl and target repositories are strictly separated
 */

/**
 * GitHub configuration from environment
 * @typedef {object} GitHubConfig
 * @property {string} token - GitHub API token (GITHUB_TOKEN env var)
 * @property {string} repo - Target repository in format "owner/repo"
 * @property {string} workDir - Base directory for isolated repos (default: "repos/")
 * @property {boolean} dryRun - If true, don't create PRs (default: false)
 */

/**
 * Git repository isolated working context
 * @typedef {object} RepoContext
 * @property {string} epoch - Night epoch ID
 * @property {string} issueKey - SonarQube issue key (AX-001)
 * @property {string} workDir - Absolute path to repos/epoch/issue/
 * @property {string} mainCheckout - Absolute path to main/ subdirectory
 * @property {string} worktreePath - Absolute path to worktree-issueKey/ subdirectory
 * @property {string} branchName - Branch name (fix/sonarqube-AX-001)
 */

/**
 * Result of Git worktree creation
 * @typedef {object} WorktreeResult
 * @property {boolean} created - true if new, false if already exists
 * @property {string} worktreePath - Absolute path to the working directory
 * @property {string} branchName - Checked-out branch name
 * @property {object} metadata - { createdAt, mainCheckoutPath }
 */

/**
 * Git commit information
 * @typedef {object} CommitInfo
 * @property {string[]} files - List of modified files relative to repo root
 * @property {number} additions - Total lines added
 * @property {number} deletions - Total lines deleted
 * @property {string} shortHash - Short commit hash
 * @property {string} message - Commit message
 */

/**
 * Pull request information
 * @typedef {object} PullRequestInfo
 * @property {string} url - Full GitHub PR URL
 * @property {number} number - PR number
 * @property {string} branchName - Source branch
 * @property {string} state - "open" | "closed" | "merged"
 * @property {object} checks - { status: "pending" | "pass" | "fail", details: {...} }
 */

/**
 * Tirion invocation result
 * @typedef {object} TirionResult
 * @property {number} exitCode - 0=success, 1=issue unsafe, 2+=error
 * @property {string} stdout - Standard output
 * @property {string} stderr - Standard error
 * @property {boolean} timedOut - True if command exceeded timeout
 * @property {string[]} modifiedFiles - Files changed (requires git diff)
 * @property {object} metadata - { duration_ms, timestamp }
 */

/**
 * Complete handoff result for one issue
 * @typedef {object} HandoffOperationResult
 * @property {string} issueKey - SonarQube issue key
 * @property {"success" | "skipped" | "tirion_declined" | "failed"} status
 * @property {string} briefPath - Path to handoff brief markdown
 * @property {PullRequestInfo} [pr] - If PR was created
 * @property {TirionResult} [tirionResult] - If Tirion was invoked
 * @property {string} [error] - Error message if failed
 */
