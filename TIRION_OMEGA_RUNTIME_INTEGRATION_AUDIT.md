# NightOwl AI: Tirion and Omega Runtime Integration Audit

**Date:** 2026-12-22
**Branch:** `feature/dynamic-config` (HEAD `9700e9e`, clean working tree before this file was added)
**Method:** read the source, the workflow YAML and the tests. Nothing in application code, workflows or configuration was changed.
**Not verified:** nothing here was observed running on GitHub. The 14 `git-worktree.test.mjs` tests fail in the sandbox used for the audit (MSYS2 `git clone` crash) and fail the same way on an unmodified `HEAD`, so the real worktree path has no passing test evidence from this audit.

> **Update (branch `feature/runtime-integration`).** The findings below describe the code as audited, before the integration work. Most items marked NOT CONNECTED, PLACEHOLDER or NOT IMPLEMENTED were addressed afterwards; `NIGHTOWL_RUNTIME_INTEGRATION_IMPLEMENTATION_REPORT.md` gives the current status of each integration, the tests that prove it and the remaining blockers.

Status labels used below:

- **IMPLEMENTED AND CONNECTED**: reachable from a CLI command or workflow step.
- **IMPLEMENTED BUT NOT CONNECTED**: working code that nothing in the runtime calls (tests only).
- **PLACEHOLDER**: code exists but returns fixed or empty results.
- **NOT IMPLEMENTED**: no code.

---

## 1. Summary

| Question | Answer |
|---|---|
| Is Tirion only the development environment? | Mostly. NightOwl has **no Tirion SDK, API or credential** anywhere. The only runtime link is `child_process.execFile(TIRION_COMMAND, TIRION_ARGS)`: it runs whatever executable the operator names. Nothing in the repo installs, configures or authenticates Tirion. |
| Does runtime code invoke Tirion? | Yes, indirectly, in two places (`src/tirion.mjs` `handOff`, `src/integrations/tirion-worker.mjs` `remediateIssue`), and only when `TIRION_COMMAND` is set. |
| What is "Omega" here? | The `@future-agi/omega-core` workflow engine. It runs the 7-step night workflow with a checkpoint after each step. Two agents run in it (triager and reporter). |
| Does Omega propose or apply code changes? | **No, not in any connected path.** The Omega agents only pick issue keys and write a summary. The module that claims to propose and apply code (`src/omega-remediation-worker.mjs`) is not imported by any runtime code. |
| What does the AI reasoning on code? | Only an external process started from `TIRION_COMMAND`, if one is configured. In CI no model credentials or `OMEGA_LIVE_MODEL` are set, so the triager and reporter run on **deterministic offline function models**: no LLM reads anything. |
| How is approval enforced? | By the GitHub Environment `nightowl-remediation-approval` plus job `needs`. The code check (`validateGitHubContext`) only tests that three strings are non-empty. |
| Is verification real? | No. Nothing re-scans SonarCloud after a fix, and `verifyIssueFix` returns a hard-coded success. |

---

## 2. Architecture diagram

```
GitHub Actions: .github/workflows/nightowl-remediation.yml
===========================================================

 schedule 18:30 UTC / workflow_dispatch
        |
        v
 JOB analyze-and-propose  (ubuntu-latest, no PAT, TIRION_COMMAND='' GITHUB_REPO='' inside the step)
   |  "Validate Tirion configuration"  (vars/secrets TIRION_COMMAND present, TIRION_ARGS is a JSON array)
   |  inline Node:  runAutonomous(loadConfig())  [src/autonomous.mjs]
   |        |
   |        v   NIGHT_SHIFT_RUN_ON_START=true  ->  runNight(config, epoch)  [src/runner.mjs]
   |        |
   |        |   OMEGA (omega-core) ----------------------------------------------------------
   |        |   OmegaRuntime + ToolRegistry + AgentWorkflowRunner
   |        |   workflow "tech-debt-night": input -> fetch_issues -> gate -> triage -> handoff -> report -> final
   |        |        fetch_issues  tool  -> src/sonar.mjs  fetchOpenIssues  (SonarCloud REST) -> src/safe.mjs pickCandidates
   |        |        gate          tool  -> src/sonar.mjs  fetchQualityGate
   |        |        triage        AGENT -> model from src/models.mjs  (offline function model in CI)
   |        |        handoff       tool  -> src/tools.mjs  handoff_to_tirion
   |        |                                 validatePicks, writes state/epochs/<epoch>/accepted.json,
   |        |                                 handOff() writes handoffs/<epoch>/<KEY>.md   (no Tirion command in analysis)
   |        |        report        AGENT -> model (offline) ; output step
   |        |   checkpoint.json written atomically after every step (src/runner.mjs checkpointSaver)
   |        |   --------------------------------------------------------------------------------
   |        v
   |   finalizeAnalysis()  [src/proposals.mjs]  -> state/proposals/<session>-<KEY>.json  + state/epochs/<session>/{meta,morning-report}.*
   |   outputs: sessionId, proposalCount, outcome
   |   check-proposals -> upload-artifact "remediation-proposals-<session>"  -> output artifactUploaded
   v
 JOB request-approval   environment: nightowl-remediation-approval   <== human gate (GitHub required reviewers)
   v   (if: proposals exist AND artifactUploaded == 'true')
 JOB execute-approved-remediations
   |  Check Tirion CLI is installed   (command -v)             <== no install step exists
   |  download-artifact -> state/proposals/ ; cli check-proposals
   |  validateGitHubContext (actor, run id, env name non-empty)
   |  Check remediation token (SPRINGPETCLINIC_PAT | GH_TOKEN)
   |  node src/cli.mjs execute --session <id>
   |        v
   |   executeSession()  [src/remediation-session.mjs]
   |        validateProposalDir -> validateGitHubContext -> recordGitHubApprovalDecision (in-memory record)
   |        TIRION_COMMAND missing -> CONFIG_MISSING
   |        GITHUB_REPO set ?
   |          yes: remediateIssuesSerial -> remediateIssue [src/integrations/tirion-worker.mjs], per issue:
   |                 setupWorktree (git clone https://github.com/<repo>.git, worktree add -b fix/sonarqube-<KEY>)
   |                 write .tirion-brief.md  ->  execFile(TIRION_COMMAND, TIRION_ARGS, {cwd: worktree})   <== the only AI code edit
   |                 getCommitInfo (git diff main...HEAD)  -> createPullRequest (gh pr create --draft)  -> cleanupWorktree
   |          no : handOff(): write brief, execFile(TIRION_COMMAND, TIRION_ARGS) with cwd = the NightOwl checkout
   |        writes state/epochs/<session>/execution.json, meta.json, morning-report.{json,md}
   |  cli report --session  -> upload nightowl-morning-report-<session>
   v
 JOB handle-approval-rejection (if approval failed)    JOB cleanup-artifacts (gh api delete of the proposals artifact)

NOT IN ANY PATH:  src/omega-remediation-worker.mjs   src/services/*   most of github-approval-bridge.mjs
```

---

## 3. Tirion integration

| Item | Finding | Status |
|---|---|---|
| Tirion SDK or API dependency | `package.json` has only `@future-agi/omega-core`, `-memory`, `-sdk`. No Tirion package. | NOT IMPLEMENTED |
| Tirion credentials | None read anywhere in `src/`. The only Tirion settings are `TIRION_COMMAND` and `TIRION_ARGS` (`src/config.mjs`, `tirion:` block, `parseArgs`). | NOT IMPLEMENTED |
| Brief for Tirion | `briefFor(issue, {epoch, gateStatus, reason})` in `src/tirion.mjs:11` builds a markdown brief with acceptance criteria. | IMPLEMENTED AND CONNECTED |
| Spawn, no-PR path | `handOff(accepted, context, {handoffDir, command, args})` in `src/tirion.mjs:39`. Writes `handoffs/<epoch>/<KEY>.md`, runs `execFile(command, args with {brief} replaced)` if `command` is set, then writes a `.done` marker. Called from `tools.mjs` (`handoff_to_tirion`) and `remediation-session.mjs` (`executeSession`). | IMPLEMENTED AND CONNECTED |
| Spawn, PR path | `remediateIssue(issue, context, config)` in `src/integrations/tirion-worker.mjs:22`. Runs `execFile(command, args, {cwd: worktree, timeout: 10 min})`. Exit code 1 is treated as "declined", not failure. | IMPLEMENTED AND CONNECTED (needs `GITHUB_REPO`) |
| Missing `TIRION_COMMAND` | `remediateIssue` returns `status: "failed", error: "CONFIG_MISSING..."`. `executeSession` returns outcome `CONFIG_MISSING`. | IMPLEMENTED AND CONNECTED |
| Installing or signing in to Tirion on the runner | No step, script or doc in the repo. | NOT IMPLEMENTED |
| Tirion as a dev tool | The repo history and `.tirion/` folder show it was used to write the project. That is outside the runtime. | n/a |

**Exact spawn contract** (from `tirion-worker.mjs`):

- Command: `execFile(TIRION_COMMAND, args)`. **No shell.** `TIRION_COMMAND` must be one executable name or path, with no arguments.
- Args: `TIRION_ARGS` as a JSON array of strings, default `["{brief}"]`. Placeholders `{brief}` (path of `.tirion-brief.md` in the worktree), `{repo}` (worktree path) and `{issue}` (issue key) are replaced with `String.replace`, so only the first occurrence per argument is replaced.
- Working directory: the worktree on `fix/sonarqube-<KEY>`.
- The prompt is the brief **file path**, not the file text, so the Tirion invocation must treat that path as input (for example `@path`).

**Gaps found in this path:**

1. No code runs `git add`, `git commit` or `git push`. `getCommitInfo` diffs `main...HEAD`, so it only sees changes Tirion committed itself, and `gh pr create --head fix/sonarqube-<KEY>` needs that branch on the remote.
2. In the no-`GITHUB_REPO` path the command runs in the NightOwl checkout, not in a worktree.
3. Exit code 1 means "declined". A Tirion run that fails for an unrelated reason with exit code 1 (for example not signed in) is recorded as `tirion_declined`, which `executeSession` treats as success.
4. The default `GITHUB_TOKEN` cannot push or open PRs in a second repository. The workflow passes `SPRINGPETCLINIC_PAT` or `GH_TOKEN` as `GH_TOKEN` to the execute step only.

---

## 4. Omega integration

### 4.1 Where Omega is initialised

`assembleRunner()` in `src/runner.mjs` (called by `runNight`, `runner.mjs:62`):

```
ToolRegistry          <- tools from createTools()  [src/tools.mjs:13]
ProviderRegistry      <- providers from buildModels(config)  [src/models.mjs:21]
OmegaRuntime({tools, providers})
nightWorkflow({...})  [src/workflow.mjs:37]    -> defineWorkflow(...).workflow
AgentWorkflowRunner({runtime, agents:[triagerSpec, reporterSpec], onEvent: checkpointSaver})
```

Invoked via `runner.run(workflow, {input: {epoch}})` for a new night, or `runner.resume(workflow, ..., {checkpoint})` when `state/epochs/<epoch>/checkpoint.json` exists and its phase is not `finished`.

### 4.2 What Omega does

| Step | Kind | What it does |
|---|---|---|
| `fetch_issues` | tool | `fetchOpenIssues(config.sonar)` then `pickCandidates` (safe code smells), `recordScan` |
| `gate` | tool | `fetchQualityGate`, `recordScan` |
| `triage` | **agent** | receives the digest text, answers `{"picks":[{key,reason}]}` |
| `handoff` | tool | `handoff_to_tirion`: `parsePicks` and `validatePicks` (re-check against the safe list, cap at `MAX_HANDOFFS`), writes `accepted.json`, hands off (see 3), records the ledger |
| `report` | **agent** | writes a five-line summary |
| `final` | output | |

Neither agent is offered tools. Source code is **never** sent to Omega: the agents see only a one-line-per-issue digest (key, severity, rule, file:line, effort, message).

### 4.3 Which model reasons

`buildModels(config)` in `src/models.mjs`:

- `OMEGA_LIVE_MODEL` set: `createLiveModel(<vendor>:<model>)` for both agents. Needs that vendor's API key variable.
- Not set: `functionModel` offline models. The triager takes the first `MAX_HANDOFFS` keys in the digest, and the reporter echoes the first 600 characters of its input.

**The workflow never sets `OMEGA_LIVE_MODEL` or any vendor key.** In CI the "AI" in Omega is therefore deterministic code.

### 4.4 How proposals, approval, execution and verification work

| Concern | What actually happens | Status |
|---|---|---|
| Source code reaches a model | Only inside Tirion, through the repo checkout. No code path sends source to Omega. | n/a |
| SonarCloud findings reach Omega | `fetch_issues` tool output (`digest`, `candidatesJson`) is templated into the triage agent input in `workflow.mjs`. | IMPLEMENTED AND CONNECTED |
| Code change proposal | A "proposal" is a **brief** (JSON file in `state/proposals/` with `brief`, `issue` and `proposedDiff.diffFingerprint = sha256(brief)`), not a diff. Created by `writeProposals` in `src/proposals.mjs:60`. | IMPLEMENTED AND CONNECTED |
| Approval enforcement | Job-level: `request-approval` uses the GitHub environment and `execute-approved-remediations` has `if: needs.request-approval.result == 'success'`. In code: `executeSession` calls `validateGitHubContext` (three non-empty strings) and `recordGitHubApprovalDecision`, which builds an in-memory record. The environment name comes from an env var set by the workflow, so the code check can be satisfied by anyone running `cli execute` with three variables set. | IMPLEMENTED AND CONNECTED (the real gate is GitHub's) |
| Approved change execution | Tirion, as in section 3. | IMPLEMENTED AND CONNECTED |
| Verification | None. After Tirion runs, only `getCommitInfo` (changed files) is checked. No tests run, and no SonarCloud rescan occurs. | NOT IMPLEMENTED in the connected path |
| Checkpoints and recovery | `runner.mjs` `checkpointSaver` writes `state/epochs/<epoch>/checkpoint.json` and `checkpoints.jsonl` after every superstep. `runNight` resumes, and abandons after `MAX_ATTEMPTS`. `runAutonomous` keeps `state/autonomous/<session>.json` and `--resume <id>`. | IMPLEMENTED AND CONNECTED (local state only) |

**Recovery limits:** state lives under `state/` on the runner, and GitHub-hosted runners are ephemeral. In the workflow, only `state/proposals/` (analysis to execute) and `state/epochs/<session>/` (report) leave the job as artifacts. A cancelled workflow cannot resume from a checkpoint. Omega itself prints `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` (tool steps re-run on resume). `handOff` `.done` markers reduce repeat handoffs.

### 4.5 Module-by-module status

| Module / function | Status | Evidence |
|---|---|---|
| `src/runner.mjs` `runNight`, `src/workflow.mjs`, `src/tools.mjs`, `src/models.mjs` | IMPLEMENTED AND CONNECTED | `cli run`, `cli tick`, `cli auto`. Tested by `test/runner.test.mjs` (crash and resume, `already_finished`, abandonment, logs) |
| `src/autonomous.mjs` `runAutonomous` | IMPLEMENTED AND CONNECTED | `cli auto`, workflow inline Node. `test/autonomous-flow.test.mjs`, `test/cli.test.mjs` |
| `src/proposals.mjs`, `src/remediation-session.mjs` | IMPLEMENTED AND CONNECTED | `cli check-proposals`, `cli execute`, workflow. `test/proposals.test.mjs` (13 tests, with injected `handOffImpl`) |
| `src/integrations/tirion-worker.mjs` `remediateIssue` | IMPLEMENTED AND CONNECTED, **happy path untested** | Only guard tests in `test/integrations/tirion-worker.test.mjs`. Its mock classes are defined but not used by the code under test |
| `src/integrations/git-worktree.mjs` | IMPLEMENTED AND CONNECTED | tested by `git-worktree.test.mjs`, which currently fails 14 of 26 in this environment |
| `src/integrations/github.mjs` `createPullRequest` | IMPLEMENTED AND CONNECTED | `test/integrations/github.test.mjs` (parsing and validation; not a real `gh` run) |
| `src/integrations/github-approval-bridge.mjs`: `validateGitHubContext`, `recordGitHubApprovalDecision`, `createApprovalSummary` | IMPLEMENTED AND CONNECTED | used by `remediation-session.mjs` and `morning-report.mjs`. `github-approval-bridge.test.mjs`, `github-approval-recovery.test.mjs` |
| Same file: `loadProposalCheckpoint`, `verifyProposalIntegrity`, `transitionTaskState`, `validateApprovalStatus`, `checkDuplicateExecution`, `handleApprovalTimeout`, `handleWorkflowCancellation`, `isReviewerAuthorized` | **IMPLEMENTED BUT NOT CONNECTED** | no caller in `src/` or workflow. Tested in isolation only |
| `src/omega-remediation-worker.mjs`: `RemediationTaskExecutor`, `createRemediationTool`, `analyzeAndProposeFix`, `applyApprovedChanges`, `runVerificationTests` | **IMPLEMENTED BUT NOT CONNECTED** | imported only by `test/omega-remediation-worker.test.mjs`, `test/omega-phase9-integration.test.mjs`, `test/security-remediation.test.mjs`. `createRemediationTool` is never registered in the `ToolRegistry`, and nothing supplies a `codeModel` |
| `omega-remediation-worker.mjs` `verifyIssueFix` | **PLACEHOLDER** | always returns `issueResolved: true, newIssuesIntroduced: false, testsPassed: true`, with a comment saying so |
| `omega-remediation-worker.mjs` `requestApproval` | **PLACEHOLDER** | returns `APPROVAL_PENDING` and never waits |
| `src/services/*` (baseline capture, SonarCloud analysis polling, verification comparator, `verifyRemediationComplete`) | **IMPLEMENTED BUT NOT CONNECTED** | imported only by each other and by `test/services/*`. No runtime code calls them |
| `@future-agi/omega-sdk`, `@future-agi/omega-memory` | NOT USED | declared in `package.json`, imported nowhere in `src/`. `ledger.mjs` documents why `FileMemoryStore` was avoided |

**Defects in the unconnected worker** (matter if someone wires it in):

- `parseModelProposal` reads `parsed.proposedFix` and `parsed.component`, but the prompt asks for `analysis`, `proposedFix`, `explanation`, `affectedLines`. `affectedFiles` will be `[undefined]`.
- `applyApprovedChanges` expects `{files: [{file, originalContent, newContent}]}`, but `executeChanges` passes the proposal object, which has no `files`. The loop applies nothing and still returns `status: "applied"`.
- Together with the placeholder `verifyIssueFix`, a task there can reach `VERIFIED` without changing any file.
- `analyzeAndProposeFix` calls `codeModel.analyze(prompt)`, an interface no model in the repo implements.

---

## 5. GitHub Actions trace (`.github/workflows/nightowl-remediation.yml`)

Workflow-level `env`: `SONAR_URL` (input or secret), `SONAR_TOKEN` (secret only), `SONAR_PROJECT_KEY`, `GITHUB_REPO` (input or `secrets.GITHUB_REPO`; GitHub does not allow secret names starting `GITHUB_`, so scheduled runs get an empty value), `TARGET_REPOSITORY_URL`, `MAX_HANDOFFS`. Inputs: `sonarUrl`, `sonarProjectKey`, `githubRepo`, `targetRepositoryUrl`, `maxHandoffs`, `resumeSession` (**declared but never read**).

| Stage | Command / action | Reads | Produces |
|---|---|---|---|
| A. `analyze-and-propose` | "Validate Tirion configuration" (bash, `jq`) | `vars/secrets.TIRION_COMMAND`, `TIRION_ARGS` | fails with `CONFIG_MISSING` / `CONFIG_INVALID` |
| | inline `node --input-type=module` heredoc: `runAutonomous(loadConfig())` | step env `TIRION_COMMAND=''`, `GITHUB_REPO=''`, `NIGHT_SHIFT_RUN_ON_START=true` | writes `KEY=VALUE` lines to `$GITHUB_OUTPUT`: `sessionId`, `proposalCount`, `outcome`, `ANALYSIS_*` |
| | `node src/cli.mjs check-proposals --session $SESSION_ID` | `state/proposals` | exits 1 if empty or invalid |
| | `upload-artifact` `remediation-proposals-<sessionId>` (`if-no-files-found: error`) | `state/proposals/` | artifact id, then `artifactUploaded=true` |
| B. `request-approval` | GitHub environment `nightowl-remediation-approval` | outputs of A | outputs `sessionId`, `proposalCount` |
| C. `execute-approved-remediations` | verify session id, checkout, `npm ci`, "Check Tirion CLI is installed" | `command -v $TIRION_COMMAND` | |
| | `download-artifact` (`github-token: GITHUB_TOKEN`, same run), `check-proposals` | | `state/proposals/` |
| | inline Node: `validateGitHubContext` | `github.actor`, `github.run_id` | |
| | "Check remediation token" | `SPRINGPETCLINIC_PAT` or `GH_TOKEN` secret | `::add-mask::` before use |
| | `node src/cli.mjs execute --session $SESSION_ID` | `TIRION_COMMAND`, `TIRION_ARGS`, `GH_TOKEN`, `GITHUB_ACTOR`, `GITHUB_RUN_ID` | `execution.json`, `meta.json`, report |
| | `node src/cli.mjs report --session $SESSION_ID` | | prints the report, exit 1 if it is missing |
| | `upload-artifact` `nightowl-morning-report-<session>` | `state/epochs/<session>/` | 30-day artifact |
| `handle-approval-rejection` | records "no remediation was applied" | | |
| `cleanup-artifacts` | `gh api` list and delete of the proposals artifact | `GITHUB_TOKEN` (`actions: write`) | `continue-on-error: true` |

**Facts that follow from the trace:**

- The analysis step blanks `TIRION_COMMAND`, so analysis never starts Tirion. It does run `handOff`, which writes briefs and `.done` markers, **and `handoff_to_tirion` still writes ledger entries and reports "handed_off"**. The ledger then hides those issues for `RESUBMIT_AFTER_DAYS` (7) even if no approval or execution follows.
- No Tirion install or sign-in step exists. `TIRION_NOT_INSTALLED` will fail the execute job on a stock runner.
- Without `OMEGA_LIVE_MODEL` the triager is the offline "cheapest first" selector.
- `NIGHT_SHIFT_RUN_ON_START=true` makes the "autonomous" session run **one** night and end, not a 15-minute scan loop.
- Proposal counts and approval counts in the morning report come from `scan` figures embedded in the proposals and from `execution.json` approval records. They are not derived from GitHub's approval API.

---

## 6. Command-to-function execution trace

### 6.1 `node src/cli.mjs auto` (and the analysis step)

| # | Caller | Callee (file) | Input | Returns |
|---|---|---|---|---|
| 1 | `process.argv` | `main(argv, config=null, now)` (`cli.mjs:52`) | `["auto", ...]` | exit code 0 or 1 |
| 2 | `main` | `parseCliOverrides` then `loadConfig(undefined, undefined, overrides)` (`config.mjs`) | env and `--sonarUrl` etc. | config object (`sonar`, `limits`, `tirion`, `github`, `nightShiftDurationMinutes` ...) |
| 3 | `main` case `auto` (`cli.mjs:94`) | `runAutonomous(config, {resumeSessionId, now})` (`autonomous.mjs:98`) | `--resume` id | `{sessionId, startedAt, endedAt, ticks, succeeded, failed, proposalCount, proposalDir, outcome, reason, success}` |
| 4 | `runAutonomous` | `initAutonomousSession` (`autonomous.mjs:38`) | state dir | `{sessionId: auto-<stamp>-<hex>, state}`, writes `state/autonomous/<id>.json` |
| 5 | `runAutonomous` loop | `checkDue(schedule)` or forced when `nightShiftRunOnStart` | `state/schedule.json` | due epoch |
| 6 | `runAutonomous` | `runNight(config, epoch, {now})` (`runner.mjs:62`) | epoch id | `{status: succeeded|failed|already_finished|abandoned, resumed, logFile, output}` |
| 7 | `runNight` | `buildModels`, `createTools`, `assembleRunner` | config | Omega runner and workflow |
| 8 | `runNight` | `runner.run(workflow, {input:{epoch}})` or `runner.resume(...)` | | workflow result; `checkpoint.json` after each step |
| 9 | workflow step `fetch_issues` | `fetchOpenIssues`, `pickCandidates`, `recordScan` | SonarCloud `api/issues/search` (fixture or HTTP) | `{totalOpen, candidateCount, digest, candidatesJson}` |
| 10 | step `gate` | `fetchQualityGate`, `recordScan` | `api/qualitygates/project_status` | `{status, failing}` |
| 11 | step `triage` | agent with the model from `buildModels` | digest text | JSON `{"picks":[...]}` |
| 12 | step `handoff` | `handoff_to_tirion.execute` (`tools.mjs`) | picks, candidates, gate | `{handedOff, declined, noChanges, alreadyHandedOff, failed, rejectedPicks, summary}`; writes `accepted.json`, ledger |
| 13 | `handoff_to_tirion` | `validatePicks(parsePicks(...))` (`safe.mjs`) | | `{accepted, rejected}` |
| 14 | `handoff_to_tirion` | `handOff(...)` (analysis: no command) | | per-issue `handed_off` plus brief path |
| 15 | step `report` | agent | facts string | text |
| 16 | `runAutonomous` `complete()` | `finalizeAnalysis` (`proposals.mjs:154`) | succeeded epochs | `{outcome, proposalCount, proposalDir}`; writes proposal files, `meta.json`, morning report |

### 6.2 `node src/cli.mjs check-proposals --session <id>`

`main` (`cli.mjs:121`) calls `validateProposalDir(dir, sessionId)` (`proposals.mjs:99`). It returns `{ok, files, proposals}` or `{ok:false, code, message}`. Exit code 0 or 1. Used in the analysis job and the execute job.

### 6.3 `node src/cli.mjs execute --session <id>`

| # | Caller | Callee | Input | Returns |
|---|---|---|---|---|
| 1 | `main` case `execute` (`cli.mjs:131`) | `executeSession(config, sessionId, {githubContext, now})` (`remediation-session.mjs:17`) | `githubContext = {actor: GITHUB_ACTOR, runId: GITHUB_RUN_ID, environment: NIGHTOWL_APPROVAL_ENVIRONMENT}` | `{sessionId, outcome, ok, message, results}` |
| 2 | `executeSession` | previous `meta.json` | | `ALREADY_COMPLETED` if finished and executed |
| 3 | `executeSession` | `validateProposalDir` | `state/proposals` | `ARTIFACT_MISSING` or `PROPOSALS_INVALID` on failure |
| 4 | `executeSession` | `validateGitHubContext` then `recordGitHubApprovalDecision(proposal, "approved", ctx)` | | `APPROVAL_NOT_GRANTED`, or approval records `{taskId, reviewer, reviewedAt, newStatus: "APPROVED"}` |
| 5 | `executeSession` | check `config.tirion.command` | | `CONFIG_MISSING` if empty |
| 6a | `executeSession` (GITHUB_REPO set) | `remediateIssuesSerial` then `remediateIssue` | issues, `{epoch: sessionId, gateStatus}`, `{github, tirion}` | per-issue `{key, status: success|tirion_declined|no_changes|failed, pr?, changes?}` |
| 7 | `remediateIssue` | `setupWorktree`, write `.tirion-brief.md`, `execFile(TIRION_COMMAND, args)`, `getCommitInfo`, `createPullRequest`, `cleanupWorktree` | | see above |
| 6b | `executeSession` (GITHUB_REPO empty) | `handOff(picks, context, {handoffDir, command, args})` | | `handed_off` per issue |
| 8 | `executeSession` `finish()` | `writeJsonAtomic(execution.json)`, `recordSessionState` then `generateMorningReport`, `writeMorningReports` | | `meta.json` (`finished` or `failed`), report files |
| 9 | outcome | any `failed` result gives `EXECUTION_FAILED`; otherwise `EXECUTED` | | exit 0 or 1 |

### 6.4 `node src/cli.mjs report --session <id>`

`main` (`cli.mjs:100`) calls `loadMorningReport(sessionDirFor(config, id))` and prints the JSON. A missing report gives `REPORT_MISSING` (exit 1).

### 6.5 Not reachable from any command

`RemediationTaskExecutor.*`, `createRemediationTool`, `analyzeAndProposeFix`, `applyApprovedChanges`, `runVerificationTests`, `verifyIssueFix`, `services/*`, and the eight unused bridge functions in section 4.5.

---

## 7. Test evidence matrix

| Claimed integration | Test(s) | Does the test prove it? |
|---|---|---|
| Omega workflow, checkpoint and resume | `test/runner.test.mjs` | Yes, with a fake SonarCloud and the offline model: crash at the gate, resume without re-reading issues, abandonment, per-step log |
| Triage plus handoff of briefs | `test/runner.test.mjs` | Yes (briefs `AX-001/002/005`, unsafe ones excluded). No Tirion command is configured in that test |
| Analysis to proposals to execution | `test/autonomous-flow.test.mjs`, `test/proposals.test.mjs` | Yes up to the injected `handOffImpl`. Tirion itself is never spawned |
| `CONFIG_MISSING` fail-fast | `test/proposals.test.mjs`, `test/integrations/tirion-worker.test.mjs` | Yes |
| Spawn of `TIRION_COMMAND` with `{brief}` | none | **No test runs `execFile` against a command** |
| Worktree, PR creation, cleanup | `test/integrations/git-worktree.test.mjs` (real git), `github.test.mjs` | Partly. The git test fails 14 of 26 in this sandbox. No test runs `gh pr create` |
| Approval enforcement in the workflow | none | No workflow tests exist. YAML was parsed and its scripts syntax-checked only |
| Omega worker lifecycle | `omega-remediation-worker.test.mjs`, `omega-phase9-integration.test.mjs` | Tests the unconnected class with a stub model. They don't prove runtime integration |
| Verification services | `test/services/*` | Unit tests of unconnected code |

---

## 8. Conclusions

1. **IMPLEMENTED AND CONNECTED, end to end:** SonarCloud read, safety filter, Omega checkpointed workflow, proposal files, human approval gate (GitHub environment), artifact handoff, `execute`, morning report, cleanup.
2. **Omega does not edit code.** In the live path it picks issue keys and summarises. In CI it does so with offline deterministic models.
3. **Tirion is an external process.** It's invoked only through `TIRION_COMMAND`/`TIRION_ARGS`, with no install, sign-in or test coverage. It is the only component that can change code, and only after a person approves in GitHub.
4. **The "Omega remediation worker" is a prototype that is not wired in.** Its approval, apply and verify steps are either unconnected, placeholders or contain defects (section 4.5).
5. **Nothing verifies a fix.** There is no test run and no SonarCloud rescan. The verification services exist but nothing calls them.
6. **Open risks for a real run:** no commit/push step before PR creation; exit code 1 maps to "declined"; analysis writes ledger entries before approval; `resumeSession` input is unused; code-level approval check can be satisfied by environment variables.
