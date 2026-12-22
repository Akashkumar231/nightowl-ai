# NightOwl AI: Runtime Integration Implementation Report

**Branch:** `feature/runtime-integration` (not pushed, not merged)
**Baseline:** `TIRION_OMEGA_RUNTIME_INTEGRATION_AUDIT.md`, written on `feature/dynamic-config`.

Statuses: IMPLEMENTED AND TESTED, IMPLEMENTED BUT NOT FULLY VERIFIED, BLOCKED BY EXTERNAL REQUIREMENT, NOT IMPLEMENTED.

## Test evidence

Command: `node --test test/*.test.mjs test/integrations/*.test.mjs test/services/*.test.mjs`

| Result | Count |
| --- | --- |
| Tests | 282 |
| Passed | 268 |
| Failed | 14 |

All 14 failures are in `test/integrations/git-worktree.test.mjs`. `git clone` crashes in the sandbox these tests ran in (`msys-2.0 NtCreateDirectoryObject 0xC0000022`). The same 14 fail on an unmodified `HEAD`, so they are an environment limit and not a regression. The real `git worktree` creation path therefore has **no passing test in this environment**. Every other component uses an injected `setupWorktree`.

Nothing was run against GitHub, SonarCloud or a real Tirion. All external services are mocked in the automated tests.

## Phase 1: execution safety defects

| # | Defect | Fix | Regression test | Status |
| --- | --- | --- | --- | --- |
| 1 | Tirion exit code 1 treated as rejection | `runTirion` throws `TirionError` `TIRION_FAILED` (also `TIRION_UNAVAILABLE`, `TIRION_TIMEOUT`, `CONFIG_MISSING`); no code path maps a failed run to a decision. `src/integrations/tirion-worker.mjs` | `test/integrations/tirion-worker.test.mjs`: "a Tirion exit code of 1 is a failed run, not a decline or a rejection" | IMPLEMENTED AND TESTED |
| 2 | Only an authenticated GitHub decision may produce APPROVED/REJECTED | `verifyGitHubApproval` reads the run's approvals from the GitHub API for the configured Environment. `recordApproval` requires verified evidence bound to the proposal fingerprint (`assertApprovalEvidence`). Only an explicit `rejected` record is a rejection; a missing token, API error or absent review is `APPROVAL_UNVERIFIED` / `APPROVAL_NOT_GRANTED` | `test/approval-verification.test.mjs`; `test/proposals.test.mjs` "execution is blocked without an approval context..." | IMPLEMENTED AND TESTED (mocked API) |
| 3 | Ledger entries written before handoff/approval | `handOff` writes a brief only (`brief_written`) when no command runs. The ledger is written in `deliverProposal` after a verified fix has a pull request | `test/remediation-pipeline.test.mjs`: ledger contains the key only after success, empty after failed tests | IMPLEMENTED AND TESTED |
| 4 | Pending proposals hide issues for seven days | Unchanged `recentKeys` window, but nothing is recorded until delivery, so a pending or failed proposal never hides an issue | same ledger test | IMPLEMENTED AND TESTED |
| 5 | Target repository not explicit | `config.target.repo` comes only from `TARGET_REPO`, `GITHUB_REPO` or `TARGET_REPOSITORY_URL`; there is no fallback. Missing target is `CONFIG_MISSING` | `test/proposals.test.mjs`, `test/remediation-pipeline.test.mjs` | IMPLEMENTED AND TESTED |
| 6 | Tirion must run only in the target worktree | `assertIsolatedWorktree` checks the folder is its own git top level, is not the app root, and that `origin` is the target. Tirion's environment drops `GH_TOKEN`, `GITHUB_TOKEN`, `SONAR_TOKEN`, `SPRINGPETCLINIC_PAT` | `test/integrations/tirion-worker.test.mjs` | IMPLEMENTED AND TESTED (mocked git) |
| 7 | NightOwl's own repository must not be modified | `assertTargetAllowed` refuses a target equal to `GITHUB_REPOSITORY` (`TARGET_IS_SELF`) at proposal, isolation, delivery and session level | tirion-worker, pipeline and proposals tests | IMPLEMENTED AND TESTED |
| 8 | `resumeSession` input | `main auto --resume` rejects anything that is not a generated session id (`SESSION_ID_INVALID`) before reaching state | `test/cli.test.mjs` plus `executeSession` id tests | IMPLEMENTED AND TESTED |
| 9 | Resume without duplicate side effects | `deliverProposal` keeps `steps.delivered` in the task checkpoint: a pushed branch is not pushed again, an existing pull request is reused, a delivered task returns `already_delivered`. `executeSession` returns `ALREADY_COMPLETED` for a finished session | "resume: a pushed branch is not pushed again..." in the pipeline test | IMPLEMENTED AND TESTED |

## Phase 2 and 4: Omega remediation and lifecycle

| Integration | Source and function | Called by | Status |
| --- | --- | --- | --- |
| Remediation tool registered in the Omega runtime | `src/tools.mjs` `createTools` returns the `createRemediationTool` tool with the other tools handed to the workflow in `src/runner.mjs` | `runNight` | IMPLEMENTED AND TESTED (`test/omega-remediation-worker.test.mjs`, `test/runner.test.mjs`) |
| Planner to remediation worker | `handoff_to_tirion` tool calls `remediation.execute` once per pick, passing issue, reason, epoch, gate status | Omega workflow tool step | IMPLEMENTED AND TESTED |
| Proposal generation | `src/remediation-pipeline.mjs` `proposeIssue`: isolated worktree, baseline capture, Tirion, captured diff, validation, security check, candidate saved | `createTools` (`propose` is injectable) | IMPLEMENTED AND TESTED (mocked) |
| Real proposed file changes | `captureChanges` in `src/integrations/git-ops.mjs` reads `git status` and returns before/after content; empty output is `NO_CHANGES`; deletions, renames and binaries are rejected | `generateChangesWithTirion` | IMPLEMENTED AND TESTED (mocked git) |
| Proposal artifact | `finalizeAnalysis` / `writeProposals` in `src/proposals.mjs` write `state/proposals/<session>-<KEY>.json` with fingerprint, baseline and scan figures; picks with no valid change are `blocked` and never reach approval | `runAutonomous` | IMPLEMENTED AND TESTED |
| `requestApproval` | `RemediationTaskExecutor.requestApprovalStep` records the pending state; the decision is the GitHub Environment | `deliverProposal` | IMPLEMENTED AND TESTED |
| `applyApprovedChanges` | `executeChanges` receives the validated `steps.proposed.files`; it refuses an empty list, a changed original or an unsafe path, and compares the real `git status` to the approved file list (`DIFF_MISMATCH`) | `deliverProposal` | IMPLEMENTED AND TESTED |
| `verifyIssueFix` | `verifyFix`: security check, target tests, SonarCloud rescan compared to the baseline. Missing baseline or scanner is `unavailable`, never fixed | `deliverProposal` | IMPLEMENTED AND TESTED (mocked rescan) |
| Commit, push, pull request | `stageAndCommit` (approved files only), `pushBranch` (token masked, never in arguments), `createPullRequest` / `findPullRequest` in `src/integrations/github.mjs`. `gh pr create` has no `--json`; the URL is now parsed from its output | `deliverProposal` | IMPLEMENTED BUT NOT FULLY VERIFIED (never run against real GitHub) |
| Final result and report | `executeSession` writes `execution.json` and `meta.json`, `generateMorningReport` lists passed/failed/unverified, pull requests and approvals | `cli execute` | IMPLEMENTED AND TESTED |

Rejected proposals are never executed: `executeSession` stops on `APPROVAL_REJECTED` before any delivery. A failed or unavailable Tirion yields a `failed` result with a `TIRION_*` code, never a decision.

## Phase 3: real Tirion execution

| Question | Finding |
| --- | --- |
| Invocation | `runTirion` uses `execFile` (no shell) with `TIRION_COMMAND`, `TIRION_ARGS` (JSON array; `{brief}`, `{repo}`, `{issue}` substituted), cwd = the isolated worktree, timeout from config. Repository context is the worktree and the brief file |
| Diff capture | The brief file is excluded; `git status` and file contents define the changes, so Tirion's exit code and stdout are never trusted as the change |
| Installed on GitHub runners? | **No.** GitHub-hosted runners do not ship a Tirion CLI. The workflow fails early with `CONFIG_MISSING` / `TIRION_NOT_INSTALLED` instead of pretending |
| Authentication in CI | Unknown. Nothing in this repository supplies Tirion credentials, and Tirion's environment deliberately drops GitHub and Sonar tokens. A non-interactive sign-in was not verified |
| Status | **BLOCKED BY EXTERNAL REQUIREMENT**: a Tirion build that is installable and signed in non-interactively on the runner, with `TIRION_COMMAND` and `TIRION_ARGS` set as repository variables. The safe boundary around it is IMPLEMENTED AND TESTED |

## Phase 5: independent verification

| Step | Where | Status |
| --- | --- | --- |
| Baseline | `captureBaseline` before Tirion runs; stored in the proposal | IMPLEMENTED AND TESTED (mocked) |
| Tests | `verifyFix` runs the target tests in the worktree; failure means no commit, push or pull request | IMPLEMENTED AND TESTED |
| Diff inspection | `executeChanges` compares `git status` with the approved list | IMPLEMENTED AND TESTED |
| Security checks | `securityCheckChanges` (secrets, workflow files) before proposal and before verification | IMPLEMENTED AND TESTED |
| Rescan and comparison | `createSonarRescanService` (`src/services/sonar-rescan.mjs`) runs `sonar-scanner`, polls the result and `compareVerification` compares with the baseline; the original issue must be gone and there must be no new regressions | IMPLEMENTED BUT NOT FULLY VERIFIED (never run against SonarCloud) |
| Scanner on the runner | `sonar-scanner` is not installed by the workflow. The execute job now warns (`SCANNER_UNAVAILABLE`); without it every fix is `unverified` and no pull request opens | **BLOCKED BY EXTERNAL REQUIREMENT** |

Only a verified fix is listed as passed. A Tirion exit code is never evidence.

## Phase 6: GitHub Actions

Changes in `.github/workflows/nightowl-remediation.yml` this phase: the execute job has `permissions: actions: read, contents: read`, passes `APPROVALS_API_TOKEN` (the run's `GITHUB_TOKEN`) only to read the approval back, and checks for `sonar-scanner`. The job did not hold a token for the approval check before, so the execute step could never have verified an approval.

Verified by reading the YAML (parsed with PyYAML, jobs and permissions confirmed): nightly cron and manual dispatch, analysis with proposal artifact upload only when files exist, the `nightowl-remediation-approval` Environment gate, no runner waiting on a person beyond the Environment's own mechanism, exact-session artifact download, proposal validation, execution, report and upload of Markdown and JSON, and per-session cleanup. **Not run on GitHub.**

## Packages `omega-sdk` and `omega-memory`

Neither is imported by `src/`, `test/` or the root scripts (`src/ledger.mjs` mentions memory only in a comment). They look unnecessary, but they were **left in place**: removing them means regenerating `package-lock.json`, and `npm uninstall` could not run in this environment (blocked by the shell's execution policy). Editing only `package.json` would make `npm ci` fail in CI. Remove them with `npm uninstall @future-agi/omega-memory @future-agi/omega-sdk` on a machine with npm access.

## Omega reasoning

The planner model comes from `src/models.mjs`: a deterministic `functionModel` unless `OMEGA_LIVE_MODEL` is set. Without it no live Omega reasoning happens, and this report does not claim it. The code change itself comes from Tirion, not from Omega.

## Remaining blockers

1. Tirion CLI installation and non-interactive authentication on the GitHub runner.
2. `sonar-scanner` on the execute runner, and a Java/Maven toolchain for the target's tests (the target is a Spring PetClinic fork).
3. A token able to push and open pull requests in the target repository (`SPRINGPETCLINIC_PAT` or `GH_TOKEN`).
4. A first real run on GitHub: push, pull request creation, approvals API read-back and rescan are covered only by mocks.
5. The 14 `git-worktree` tests need an environment where `git clone` works.
6. Rotate the old SonarCloud token that appeared in earlier chat logs.
