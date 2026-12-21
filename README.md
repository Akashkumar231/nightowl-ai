# NightOwl AI: tech debt night crew

Two [Omega](https://github.com/future-agi/omega) agents work together every night:

1. **Triager** (`debt-triager`) reads tonight's safe SonarQube issues and picks the ones Tirion can fix mechanically.
2. **Gatekeeper** (`debt-reporter`) reads the quality gate and the handoff result, and writes the morning report.

Plain code does everything that has a side effect: reading SonarQube, applying the safety rule, and handing briefs to Tirion. The agents are offered no tools.

```
input -> fetch_issues -> gate -> triage (agent) -> handoff -> report (agent) -> final
```

The structure follows two Omega cookbook recipes:
[39 crash-safe workflow](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow)
(a checkpoint is written to disk after every step, and a restart resumes from it) and
[41 nightly scheduled agent](https://github.com/future-agi/omega/tree/main/examples/cookbook/41-nightly-scheduled-agent)
(a schedule file with `lastRunAt`, one epoch per night, cron calls `tick`).

## Setup

Requires Node.js 22.18 or later.

```sh
npm install              # installs @future-agi/omega-core, -sdk and -memory
cp .env.example .env     # then edit .env (on Windows: copy .env.example .env)
```

Only the `@future-agi` packages are used. Do not install anything from the `@omega` scope: those names belong to unrelated third parties.

### Try it offline first

No SonarQube, key or network needed. In `.env` set `SONAR_FIXTURE=fixtures/sonar-sample.json`, leave `OMEGA_LIVE_MODEL` empty, then:

```sh
npm run start            # runs one night now
```

Briefs appear in `handoffs/`, the step log in `runs/` and the saved progress in `state/`.

### Run it for real

1. Set `SONAR_URL`, `SONAR_TOKEN` and `SONAR_PROJECT_KEY` in `.env`.
2. Set `OMEGA_LIVE_MODEL` to `<vendor>:<model>`, for example `openai:gpt-4o-mini`, plus that vendor's key variable. Without it the crew uses a deterministic offline model.
3. Tell it how to start Tirion. Every handoff is always written as a brief, `handoffs/<night>/<issue>.md`. To also launch Tirion per brief, set `TIRION_COMMAND` and `TIRION_ARGS` (a JSON array; `{brief}` is replaced by the brief's path). Use the invocation your Tirion install documents.
4. Schedule `tick` from cron or Task Scheduler every 15 minutes, so a missed firing is picked up by the next one:

```sh
*/15 * * * * cd /path/to/NightOwl_AI && npm run tick >> state/tick.log 2>&1
```

`npm run init` creates the schedule first. It sets `lastRunAt` to the latest slot that has passed, so no past night is run. `tick` does that itself if you forget.

## Commands

| Command | What it does |
| --- | --- |
| `npm run init` | Create `state/schedule.json`. Never overwrites an existing one. |
| `npm run tick` | Run tonight's night if it is due. Safe to call repeatedly. |
| `npm run start` | Run or resume a night now: `npm run start -- --epoch <id>` resumes a named night. |
| `npm run status` | Show the schedule and whether a night is due. |
| `npm test` | Run the tests. |

## What is safe

An issue goes to the triager only if all of these hold (`src/safe.mjs`):

- it is an open `CODE_SMELL` of severity `INFO`, `MINOR` or `MAJOR`;
- SonarQube's effort estimate is at most `MAX_EFFORT_MINUTES` (default 30);
- it has no security-flavoured tag (`security`, `cwe`, `owasp`, `sql`, `cert`, `concurrency`);
- it was not handed over in the last `RESUBMIT_AFTER_DAYS` days.

The triager can only choose among those. The handoff step checks its picks again, drops anything that is not a candidate, and caps the night at `MAX_HANDOFFS`. Each brief tells Tirion to make the smallest change, keep behaviour, add no new issues, and revert and report if it cannot keep the quality gate green. The gate status is read each night and put in every brief and in the report.

## Progress and restarts

- `state/epochs/<night>/checkpoint.json` is the last saved step. It is written through a temp file and a rename after every step, before the next one starts.
- A restarted process reads it and continues with the next step. Finished steps are not run again.
- A step that was running when the process died runs again. Handoffs are safe to repeat: a `<issue>.md.done` marker is written only after a handoff succeeds, and a marked issue is skipped. Omega prints a one-time warning that tool steps have no durable journal; that is expected here for this reason.
- `state/epochs/<night>/meta.json` counts attempts. After `MAX_ATTEMPTS` failures a night is abandoned; the next night starts fresh.
- `state/schedule.json` moves `lastRunAt` forward only after a night succeeds, so a failed night is retried by the next tick. Missed nights are not replayed one by one, because the issues are read as they are now.
- `state/handoff-ledger.json` remembers which issues went to Tirion. It is a plain file rather than an `omega-memory` `FileMemoryStore`, because that store takes its lock through a symlink, which Windows refuses without Developer Mode.

## Logs

Every attempt writes `runs/<UTC time>-<night>.log.jsonl`, one JSON object per line with an ISO timestamp, level, step, message and data. A resumed attempt gets its own file, so a night's history is the set of files with its name. Issue text is not logged.

## SonarQube checks

`sonar-project.properties` scans `src` and `test`, reads coverage from `coverage/lcov.info`, and sets `sonar.qualitygate.wait=true` so the scan fails when the gate is red.

```sh
npm run test:coverage
npm run sonar            # needs sonar-scanner and SONAR_HOST_URL / SONAR_TOKEN in the shell
```

`sonar-scanner` is not an npm dependency of this project.

## Layout

```
src/cli.mjs        commands          src/workflow.mjs  the two agents and the step graph
src/runner.mjs     run/resume        src/tools.mjs     fetch_issues, quality_gate, handoff_to_tirion
src/schedule.mjs   nightly slots     src/safe.mjs      safety rule and pick validation
src/sonar.mjs      SonarQube client  src/tirion.mjs    briefs and the handoff
src/runlog.mjs     runs/ log         src/models.mjs    live or offline models
```
