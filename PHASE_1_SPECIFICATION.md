# Phase 1: GitHub & Tirion Integration Specification

## Verification Results

**Confirmed Complete** (13 modules, 12/12 tests pass):
- ✅ SonarQube integration (`sonar.mjs`)
- ✅ Safety filtering & picking (`safe.mjs`)
- ✅ Workflow definition (`workflow.mjs`)
- ✅ Omega runtime & agents (`runner.mjs`)
- ✅ Brief generation (`tirion.mjs`)
- ✅ Config, files, schedule, models, logging

**Missing - Phase 1 Deliverables**:
- ❌ GitHub integration module (`src/integrations/github.mjs`)
- ❌ Git worktree management (`src/integrations/git-worktree.mjs`)
- ❌ Target repository isolation configuration
- ❌ Tirion headless invocation with repo context
- ❌ PR creation & tracking
- ❌ Repository configuration in .env.example

---

## Phase 1 Implementation Tasks

### Task 1: Git Worktree & Repository Isolation
**Purpose**: Implement isolated working directories per issue, with safe branch management.

**Deliverables**:

```javascript
// src/integrations/git-worktree.mjs

export async function setupRepositoryWorktree(repoConfig, issueKey, epoch) {
  // 1. Clone target repo if not exists
  //    Location: repos/<epoch>/<issueKey>/main
  //    Auth: Use GITHUB_TOKEN from repoConfig
  //    Name/email: Configure git user
  //
  // 2. Create feature branch
  //    Name: fix/sonarqube-<issueKey>
  //    Base: main (or configured defaultBranch)
  //
  // 3. Create git worktree
  //    Location: repos/<epoch>/<issueKey>/worktree-<issueKey>
  //    Branch: fix/sonarqube-<issueKey>
  //
  // Returns: { repoPath, branchName, worktreePath }
}

export async function commitAndPush(worktreePath, message, repoConfig) {
  // 1. Stage all changes: git add .
  // 2. Commit with message
  // 3. Push to origin using GITHUB_TOKEN (HTTPS)
  // 4. Return: { commitHash, branch }
}

export async function cleanupWorktree(worktreePath) {
  // 1. Remove git worktree
  // 2. Delete working directory
  // 3. Verify cleanup succeeded
}
```

**Configuration** (.env.example additions):
```bash
# Target repository to remediate
TARGET_REPOSITORY_URL=https://github.com/owner/repo.git
GITHUB_TOKEN=ghp_xxxx...  # Must have repo:write permissions
TARGET_REPO_DEFAULT_BRANCH=main
```

**Safety Guarantees**:
- Never operates on main branch directly
- Uses worktrees for isolation (prevents Windows file locking)
- Atomic push (all-or-nothing)
- Rollback on error

**Tests**:
- `test/integrations/git-worktree.test.mjs` (mocked git commands)
- Verify branch name collision detection
- Verify cleanup on failure

---

### Task 2: GitHub Integration & PR Workflow
**Purpose**: Create PRs from fixed code, poll status, verify tests pass.

**Deliverables**:

```javascript
// src/integrations/github.mjs

export async function createPullRequest(config, context) {
  // 1. Use GitHub CLI: gh pr create --draft --repo owner/repo ...
  // 2. Title: "Fix SonarQube <key>: <rule>"
  // 3. Body: Include brief markdown
  // 4. Base: main (or TARGET_REPO_DEFAULT_BRANCH)
  // 5. Head: fix/sonarqube-<issueKey>
  // 6. Draft: true (don't auto-merge)
  // 
  // Returns: { url: "https://github.com/...", number: 123, branch: "fix/sonarqube-..." }
}

export async function checkPRStatus(owner, repo, prNumber) {
  // 1. Use GitHub CLI: gh pr view <number> --json state,statusCheckRollup,reviews
  // 2. Return: {
  //      state: "OPEN" | "CLOSED" | "MERGED",
  //      checks: [{status: "PASS" | "FAIL" | "PENDING"}],
  //      reviews: [{state: "APPROVED" | "CHANGES_REQUESTED"}]
  //    }
}

export async function waitForPRChecks(owner, repo, prNumber, maxWaitMs = 600000) {
  // Poll checkPRStatus every 10 seconds until checks complete or timeout
  // Return: { passed: boolean, checks: CheckResult[] }
}

export async function validateRepositoryPermissions(repoUrl, token) {
  // 1. Test: clone with token (verify write access)
  // 2. Test: dry-run push (verify auth)
  // 3. Verify branch protection rules exist on main
  // 4. Return: { canWrite: boolean, protectionEnabled: boolean }
}
```

**Configuration** (.env.example additions):
```bash
# GitHub requires these to be set
GITHUB_TOKEN=ghp_xxxx...
TARGET_REPOSITORY_URL=https://github.com/owner/repo.git
```

**Safety Guarantees**:
- Uses GitHub CLI (no auto-merge in code path)
- Starts PRs as drafts
- Verifies branch protection is enabled
- Logs all PR URLs in result for human review
- Never auto-merges

**Tests**:
- `test/integrations/github.test.mjs` (mocked gh CLI)
- Verify PR creation with correct title/body
- Verify status polling timeout behavior
- Verify permission validation catches missing token

---

### Task 3: Tirion Headless CLI Integration Update
**Purpose**: Execute Tirion with repo context and capture results.

**Update** `src/tirion.mjs`:

```javascript
// Add to handOff function:

export async function handOff(accepted, context, {
  handoffDir,
  command,
  args,
  githubConfig,          // NEW: { repo, token, owner }
  repoConfig             // NEW: { url, defaultBranch }
}) {
  // ... existing brief generation ...

  for (const { issue, reason } of accepted) {
    // ... write brief ...

    if (command) {
      try {
        // NEW: Setup repo worktree first
        const { worktreePath, branchName } = await setupRepositoryWorktree(
          repoConfig,
          issue.key,
          context.epoch
        );

        // NEW: Expand args to include --cd flag
        const expandedArgs = args.map(arg =>
          arg.replaceAll("{brief}", brief)
            .replaceAll("{cd}", worktreePath)
            .replaceAll("{repo}", repoConfig.url)
            .replaceAll("{issue}", issue.key)
        );

        // Run Tirion
        await run(command, expandedArgs, {
          timeout: COMMAND_TIMEOUT_MS,
          env: {
            ...process.env,
            GITHUB_TOKEN: githubConfig.token
          }
        });

        // NEW: Commit and push
        const { commitHash } = await commitAndPush(
          worktreePath,
          `Fix SonarQube ${issue.key}: ${issue.rule}`,
          repoConfig
        );

        // NEW: Create PR
        const pr = await createPullRequest(githubConfig, {
          issueKey: issue.key,
          branchName,
          briefContent: readFileSync(brief, 'utf8'),
          rule: issue.rule
        });

        results.push({
          key: issue.key,
          status: "handed_off",
          brief,
          pr,
          commit: commitHash
        });

        // NEW: Poll PR checks (but DON'T merge)
        const checks = await waitForPRChecks(
          githubConfig.owner,
          githubConfig.repo,
          pr.number,
          600000  // 10 minute timeout
        );

        // Log check results for morning report
        // But never auto-merge

      } catch (error) {
        results.push({
          key: issue.key,
          status: "failed",
          error: String(error.message).split("\n")[0]
        });
        // NEW: Cleanup worktree on error
        await cleanupWorktree(worktreePath).catch(() => {});
        continue;
      }
    }

    writeFileSync(marker, new Date().toISOString());
  }

  return results;
}
```

**Configuration Update** (.env.example):
```bash
# Tirion invocation with repo context
TIRION_COMMAND=tirion
TIRION_ARGS=["--prompt","{brief}","--cd","{cd}","--output-last-message"]
```

**Tests**:
- `test/integrations/tirion-cli.test.mjs` (mocked execFile)
- Verify command args are properly expanded
- Verify exit code handling (0=success, 1=declined, 2+=error)
- Verify worktree cleanup on failure

---

## Directory Structure After Phase 1

```
src/
├── cli.mjs
├── config.mjs
├── runner.mjs
├── workflow.mjs
├── models.mjs
├── safe.mjs
├── sonar.mjs
├── schedule.mjs
├── runlog.mjs
├── files.mjs
├── ledger.mjs
├── tools.mjs
│
├── integrations/           [NEW DIRECTORY]
│   ├── github.mjs         [NEW]
│   ├── git-worktree.mjs   [NEW]
│   └── tirion.mjs         [MOVED from src/]
│
└── (other existing files)

test/
├── runner.test.mjs
├── safe.test.mjs
├── schedule.test.mjs
│
└── integrations/           [NEW DIRECTORY]
    ├── github.test.mjs     [NEW]
    ├── git-worktree.test.mjs [NEW]
    └── tirion-cli.test.mjs [NEW]
```

---

## Configuration Changes

### .env.example additions:

```bash
# === PHASE 1: GitHub and Target Repository ===

# Target GitHub repository to remediate (must be separate from NightOwl_AI)
TARGET_REPOSITORY_URL=https://github.com/owner/project.git
TARGET_REPO_DEFAULT_BRANCH=main

# GitHub authentication (requires repo:write scope)
GITHUB_TOKEN=ghp_xxxx...

# Tirion CLI invocation with repo context
TIRION_COMMAND=tirion
TIRION_ARGS=["--prompt","{brief}","--cd","{cd}","--output-last-message"]

# Optional: Repositories directory (default: repos/)
REPOS_DIR=repos
```

---

## Success Criteria for Phase 1

✅ **GitHub Integration**
- Create a PR from a fixed branch
- Verify branch protection prevents direct main commits
- Poll PR status (with no auto-merge)
- Log PR URL for morning report

✅ **Git Worktree Management**
- Clone target repo to isolated directory
- Create feature branch per issue
- Create git worktree for safe isolation
- Push changes via HTTPS with token auth
- Clean up worktree on success/failure

✅ **Tirion Headless Invocation**
- Pass brief file path and working directory via --cd flag
- Run Tirion in headless mode with --prompt and --output-last-message
- Capture exit code (0=success, 1=declined, 2+=error)
- Handle timeouts gracefully

✅ **Testing**
- All existing 12/12 tests still pass
- New integration tests for GitHub, Git, Tirion (mocked)
- Verify worktree isolation
- Verify no commits to main branch

✅ **Configuration**
- .env.example includes all required vars
- Target repo is validated at startup
- Branch protection is verified before first handoff

---

## Risks & Mitigations

| Risk | Severity | Mitigation |
|------|----------|-----------|
| Corrupted main branch | 🔴 Critical | Worktrees + branch protection validation + pre-flight checks |
| Duplicate PRs on restart | 🟡 High | Existing `.done` markers + atomic operations |
| GitHub token exposure | 🔴 Critical | Never log token; use env vars only; validate in CI |
| File locking on Windows | 🟠 Medium | Use git worktrees (not shared checkout) |
| Network failures mid-push | 🟠 Medium | Checkpoint system + atomic writes |
| PR checks timeout | 🟠 Medium | Configurable timeout with graceful timeout |

---

## Implementation Order

1. **Git Worktree** (Subagent 1) - Foundation for isolation
2. **GitHub Integration** (Subagent 2) - PR creation & status
3. **Tirion CLI Update** (Subagent 3) - Wire everything together
4. **Config & Tests** (Subagent 3) - Validation & coverage
5. **Integration & Verification** (Main) - Run end-to-end, verify safety

---

## Deliverables Checklist

- [ ] `src/integrations/git-worktree.mjs` - Worktree management
- [ ] `src/integrations/github.mjs` - GitHub CLI integration
- [ ] `src/integrations/` directory created
- [ ] `src/tirion.mjs` - Updated with repo/PR wiring
- [ ] `src/config.mjs` - Target repo configuration validation
- [ ] `.env.example` - New env vars documented
- [ ] `test/integrations/git-worktree.test.mjs` - Worktree tests
- [ ] `test/integrations/github.test.mjs` - GitHub tests
- [ ] `test/integrations/tirion-cli.test.mjs` - Tirion tests
- [ ] All existing 12 tests still pass
- [ ] No files modified outside Phase 1 scope
- [ ] Git history clean (commits per task)
