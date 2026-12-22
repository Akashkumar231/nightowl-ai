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

/** owner/repo from "owner/repo" or an https://github.com/owner/repo(.git) URL; undefined for anything else. */
export function normalizeRepo(value) {
  if (!value) return undefined;
  const text = String(value).trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  const url = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)$/i.exec(text);
  if (url) return `${url[1]}/${url[2]}`;
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(text) ? text : undefined;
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
  if (overrides.githubRepo) {
    config.github.repo = normalizeRepo(overrides.githubRepo) ?? overrides.githubRepo;
    config.target.repo = config.github.repo;
  }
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
  // The repository that receives fixes must be named explicitly: TARGET_REPO, else GITHUB_REPO, else
  // TARGET_REPOSITORY_URL. Nothing falls back to the NightOwl checkout or to GITHUB_REPOSITORY.
  const targetRepo =
    normalizeRepo(env.TARGET_REPO) ?? normalizeRepo(env.GITHUB_REPO) ?? normalizeRepo(env.TARGET_REPOSITORY_URL);
  const list = (value) => (emptyToUndefined(value) ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  const config = {
    appRoot: resolve(cwd),
    stateDir: resolve(cwd, emptyToUndefined(env.STATE_DIR) ?? "state"),
    runsDir: resolve(cwd, emptyToUndefined(env.RUNS_DIR) ?? "runs"),
    handoffDir: resolve(cwd, emptyToUndefined(env.HANDOFF_DIR) ?? "handoffs"),
    sonar: {
      url: stripTrailingSlashes(emptyToUndefined(env.SONAR_URL)),
      token: emptyToUndefined(env.SONAR_TOKEN),
      projectKey: emptyToUndefined(env.SONAR_PROJECT_KEY),
      organization: emptyToUndefined(env.SONAR_ORGANIZATION),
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
      args: parseArgs(env.TIRION_ARGS),
      timeoutMs: positiveInt(env.TIRION_TIMEOUT_MINUTES, 10) * 60_000
    },
    github: {
      repo: targetRepo
    },
    target: {
      repo: targetRepo
    },
    // The repository this application runs from (set by GitHub Actions); fixes must never target it.
    selfRepo: normalizeRepo(env.GITHUB_REPOSITORY) ?? normalizeRepo(env.NIGHTOWL_SELF_REPO),
    approval: {
      environment: emptyToUndefined(env.NIGHTOWL_APPROVAL_ENVIRONMENT) ?? "nightowl-remediation-approval",
      authorizedReviewers: list(env.NIGHTOWL_AUTHORIZED_REVIEWERS)
    },
    verification: {
      scannerCommand: emptyToUndefined(env.SONAR_SCANNER_COMMAND) ?? "sonar-scanner",
      testTimeoutMs: positiveInt(env.VERIFY_TEST_TIMEOUT_MINUTES, 10) * 60_000,
      analysisTimeoutMs: positiveInt(env.SONAR_ANALYSIS_TIMEOUT_MINUTES, 10) * 60_000
    },
    targetRepository: {
      url: emptyToUndefined(env.TARGET_REPOSITORY_URL)
    },
    env
  };
  return applyOverrides(config, overrides);
}
