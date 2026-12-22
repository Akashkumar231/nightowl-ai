import { readFileSync } from "node:fs";

const PAGE_SIZE = 100;
const MAX_PAGES = 5;

/** Converts a SonarQube effort string such as "1d2h30min" to minutes (a day is 8 hours). */
export function effortMinutes(effort) {
  if (typeof effort !== "string") return Number.POSITIVE_INFINITY;
  const match = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)min)?$/.exec(effort.trim());
  if (!match || effort.trim() === "") return Number.POSITIVE_INFINITY;
  const [, days = 0, hours = 0, minutes = 0] = match;
  return Number(days) * 480 + Number(hours) * 60 + Number(minutes);
}

function authHeaders(token) {
  return token ? { Authorization: `Basic ${Buffer.from(`${token}:`).toString("base64")}` } : {};
}

async function getJson(sonar, path, params, fetchImpl) {
  const url = new URL(`${sonar.url}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  const response = await fetchImpl(url, { headers: { Accept: "application/json", ...authHeaders(sonar.token) } });
  if (!response.ok) {
    // The URL is not echoed: it can carry the project key, and the token is only in a header.
    throw new Error(`SonarQube ${path} answered HTTP ${response.status}`);
  }
  return response.json();
}

function requireServer(sonar) {
  if (!sonar.url || !sonar.projectKey) {
    throw new Error("Set SONAR_URL and SONAR_PROJECT_KEY, or SONAR_FIXTURE for an offline run");
  }
}

function readFixture(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Open issues of the project, normalised to the fields the crew uses. */
export async function fetchOpenIssues(sonar, fetchImpl = fetch) {
  if (sonar.fixtureFile) return readFixture(sonar.fixtureFile).issues ?? [];
  requireServer(sonar);
  const issues = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await getJson(
      sonar,
      "/api/issues/search",
      {
        componentKeys: sonar.projectKey,
        resolved: "false",
        statuses: "OPEN,CONFIRMED,REOPENED",
        ps: PAGE_SIZE,
        p: page,
        ...(sonar.branch ? { branch: sonar.branch } : {})
      },
      fetchImpl
    );
    issues.push(...(body.issues ?? []));
    if (page * PAGE_SIZE >= (body.paging?.total ?? 0)) break;
  }
  return issues;
}

/** The project's quality gate: { status: "OK" | "WARN" | "ERROR" | "NONE", failing: string[] }. */
export async function fetchQualityGate(sonar, fetchImpl = fetch) {
  const body = sonar.fixtureFile
    ? { projectStatus: readFixture(sonar.fixtureFile).qualityGate ?? { status: "OK" } }
    : (requireServer(sonar),
      await getJson(
        sonar,
        "/api/qualitygates/project_status",
        { projectKey: sonar.projectKey, ...(sonar.branch ? { branch: sonar.branch } : {}) },
        fetchImpl
      ));
  const status = body.projectStatus ?? body;
  const failing = (status.conditions ?? [])
    .filter((condition) => condition.status === "ERROR")
    .map((condition) => condition.metricKey);
  return { status: status.status ?? "NONE", failing };
}
