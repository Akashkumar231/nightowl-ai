import { resolve } from "node:path";

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Scan window in minutes: NIGHT_SHIFT_DURATION_MINUTES wins, then legacy NIGHT_SHIFT_DURATION_HOURS, then 15. */
function durationMinutes(env) {
  const minutes = Number.parseInt(env.NIGHT_SHIFT_DURATION_MINUTES ?? "", 10);
  if (Number.isFinite(minutes) && minutes > 0) return minutes;
  const hours = Number.parseInt(env.NIGHT_SHIFT_DURATION_HOURS ?? "", 10);
  if (Number.isFinite(hours) && hours > 0) return hours * 60;
  return 15;
}

function hourUtc(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : fallback;
}

function parseArgs(value) {
  if (!value) return ["{brief}"];
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("TIRION_ARGS must be a JSON array of strings, for example [\"{brief}\"]");
  }
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    throw new Error("TIRION_ARGS must be a JSON array of strings, for example [\"{brief}\"]");
  }
  return parsed;
}

function stripTrailingSlashes(url) {
  if (!url) return url;
  let result = url;
  while (result.endsWith('/')) {
    result = result.slice(0, -1);
  }
  return result;
}

function applyOverrides(baseConfig, overrides = {}) {
  if (!overrides || typeof overrides !== 'object') return baseConfig;
  const config = { ...baseConfig };
  if (overrides.sonarUrl) config.sonar.url = overrides.sonarUrl;
  // Credentials are never overridable here: SONAR_TOKEN comes from the environment or a secret only.
  if (overrides.sonarProjectKey) config.sonar.projectKey = overrides.sonarProjectKey;
  if (overrides.githubRepo) config.github.repo = overrides.githubRepo;
  if (overrides.targetRepositoryUrl) config.targetRepository.url = overrides.targetRepositoryUrl;
  if (overrides.maxHandoffs) {
    const val = parseInt(overrides.maxHandoffs, 10);
    if (Number.isInteger(val) && val > 0) config.limits.maxHandoffs = val;
  }
  return config;
}

/** Reads every setting from the environment once; nothing else in the project touches process.env. */
export function loadConfig(env = process.env, cwd = process.cwd(), overrides = {}) {
  const emptyToUndefined = (value) => (value && value.trim() !== "" ? value.trim() : undefined);
  const config = {
    stateDir: resolve(cwd, emptyToUndefined(env.STATE_DIR) ?? "state"),
    runsDir: resolve(cwd, emptyToUndefined(env.RUNS_DIR) ?? "runs"),
    handoffDir: resolve(cwd, emptyToUndefined(env.HANDOFF_DIR) ?? "handoffs"),
    sonar: {
      url: stripTrailingSlashes(emptyToUndefined(env.SONAR_URL)),
      token: emptyToUndefined(env.SONAR_TOKEN),
      projectKey: emptyToUndefined(env.SONAR_PROJECT_KEY),
      fixtureFile: emptyToUndefined(env.SONAR_FIXTURE)
        ? resolve(cwd, env.SONAR_FIXTURE.trim())
        : undefined
    },
    limits: {
      maxHandoffs: positiveInt(env.MAX_HANDOFFS, 5),
      maxEffortMinutes: positiveInt(env.MAX_EFFORT_MINUTES, 30),
      resubmitAfterDays: positiveInt(env.RESUBMIT_AFTER_DAYS, 7),
      maxAttempts: positiveInt(env.MAX_ATTEMPTS, 3)
    },
    scheduleHourUtc: hourUtc(env.SCHEDULE_HOUR_UTC, 2),
    scanIntervalMinutes: positiveInt(env.SCAN_INTERVAL_MINUTES, 10),
    nightShiftDurationMinutes: durationMinutes(env),
    nightShiftRunOnStart: ["1", "true", "yes"].includes((env.NIGHT_SHIFT_RUN_ON_START ?? "").trim().toLowerCase()),
    liveModel: emptyToUndefined(env.OMEGA_LIVE_MODEL),
    tirion: {
      command: emptyToUndefined(env.TIRION_COMMAND),
      args: parseArgs(env.TIRION_ARGS)
    },
    github: {
      repo: emptyToUndefined(env.GITHUB_REPO)
    },
    targetRepository: {
      url: emptyToUndefined(env.TARGET_REPOSITORY_URL)
    },
    env
  };
  return applyOverrides(config, overrides);
}
