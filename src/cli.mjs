import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";
import { readJson } from "./files.mjs";
import { runNight } from "./runner.mjs";
import { runAutonomous } from "./autonomous.mjs";
import { generateMorningReport, writeMorningReports, loadMorningReport } from "./morning-report.mjs";
import { checkDue, epochIdFor, initSchedule, markNightDone, scheduleFile } from "./schedule.mjs";
import { isValidSessionId, proposalDir, sessionDirFor, validateProposalDir } from "./proposals.mjs";
import { executeSession } from "./remediation-session.mjs";

const USAGE = `Usage: node src/cli.mjs <command>

  init      create state/schedule.json (the first night is the next scheduled slot)
  tick      run tonight's night if it is due; safe to call from cron every 15 minutes
  run       run (or resume) a night now, outside the schedule; --epoch <id> resumes a named night
  status    show the schedule
  auto      run 15-minute autonomous workflow (NIGHT_SHIFT_DURATION_MINUTES); --resume <sessionId> to resume a session
  report    print the morning report of a session; --session <sessionId> required
  check-proposals  validate the proposal files of a session; --session <sessionId> required, --dir <path> optional
  execute   execute the approved proposals of a session; --session <sessionId> required`;

function optionValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

const print = (value) => console.log(JSON.stringify(value, null, 2));

function parseCliOverrides(argv) {
  const overrides = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) continue;
    const keyMap = {
      'sonarUrl': 'sonarUrl',
      'sonarProjectKey': 'sonarProjectKey',
      'githubRepo': 'githubRepo',
      'targetRepositoryUrl': 'targetRepositoryUrl',
      'maxHandoffs': 'maxHandoffs'
    };
    if (keyMap[key]) {
      overrides[keyMap[key]] = value;
      i++;
    }
  }
  return overrides;
}

export async function main(argv, config = null, now = () => new Date()) {
  const overrides = parseCliOverrides(argv);
  if (!config) {
    config = loadConfig(undefined, undefined, overrides);
  }
  const commandArgv = argv.filter((arg, i) => {
    if (arg.startsWith('--')) return false;
    if (i > 0 && argv[i - 1].startsWith('--')) return false;
    return true;
  });
  const [command] = commandArgv;
  switch (command) {
    case "init": {
      const { created, schedule } = initSchedule(config.stateDir, config.scheduleHourUtc, now());
      print({ created, file: scheduleFile(config.stateDir), schedule });
      return 0;
    }
    case "status": {
      const schedule = readJson(scheduleFile(config.stateDir));
      print(schedule ? { schedule, ...checkDue(schedule, now()) } : { schedule: null, hint: "run init first" });
      return 0;
    }
    case "tick": {
      const { schedule } = initSchedule(config.stateDir, config.scheduleHourUtc, now());
      const due = checkDue(schedule, now());
      if (!due.due) {
        print(due);
        return 0;
      }
      const result = await runNight(config, due.epoch, { now });
      if (result.status === "succeeded" || result.status === "already_finished") {
        markNightDone(config.stateDir, due.dueAt);
      }
      print({ ...due, result: { status: result.status, resumed: result.resumed, logFile: result.logFile } });
      return result.status === "succeeded" || result.status === "already_finished" ? 0 : 1;
    }
    case "run": {
      const epoch = optionValue(argv, "--epoch") ?? `manual-${epochIdFor(now())}`;
      const result = await runNight(config, epoch, { now });
      print({ epoch, ...result });
      return result.status === "succeeded" || result.status === "already_finished" ? 0 : 1;
    }
    case "auto": {
      const resumeSessionId = optionValue(argv, "--resume");
      if (resumeSessionId !== undefined && !isValidSessionId(resumeSessionId)) {
        console.error(`Error [SESSION_ID_INVALID]: ${JSON.stringify(resumeSessionId)} is not a valid NightOwl session id.`);
        return 1;
      }
      const result = await runAutonomous(config, { resumeSessionId, now });
      print(result);
      return result.success ? 0 : 1;
    }
    case "report": {
      const sessionId = optionValue(argv, "--session");
      if (!sessionId) {
        console.error("Error: --session <sessionId> is required");
        return 1;
      }
      const sessionDir = sessionDirFor(config, sessionId);
      let report;
      try {
        report = loadMorningReport(sessionDir);
      } catch (error) {
        console.error(`Error [REPORT_UNREADABLE]: Session report for ${sessionId} could not be loaded: ${error.message}`);
        return 1;
      }
      if (!report) {
        console.error(`Error [REPORT_MISSING]: Session report for ${sessionId} could not be loaded: no morning-report.json in ${sessionDir}.`);
        return 1;
      }
      print(report);
      return 0;
    }
    case "check-proposals": {
      const sessionId = optionValue(argv, "--session");
      const check = validateProposalDir(optionValue(argv, "--dir") ?? proposalDir(config), sessionId);
      if (!check.ok) {
        console.error(`Error [${check.code}]: ${check.message}`);
        return 1;
      }
      print({ sessionId, proposalCount: check.files.length, files: check.files });
      return 0;
    }
    case "execute": {
      const sessionId = optionValue(argv, "--session");
      const env = config.env ?? process.env;
      const githubContext = {
        actor: env.GITHUB_ACTOR,
        runId: env.GITHUB_RUN_ID,
        environment: config.approval?.environment ?? env.NIGHTOWL_APPROVAL_ENVIRONMENT
      };
      const result = await executeSession(config, sessionId, { githubContext, now });
      print(result);
      if (!result.ok) console.error(`Error [${result.outcome}]: ${result.message}`);
      return result.ok ? 0 : 1;
    }
    default:
      console.log(USAGE);
      return command === undefined ? 0 : 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
