import { effortMinutes } from "./sonar.mjs";

const SAFE_SEVERITIES = new Set(["INFO", "MINOR", "MAJOR"]);
const SEVERITY_RANK = { MAJOR: 0, MINOR: 1, INFO: 2 };
const OPEN_STATUSES = new Set(["OPEN", "REOPENED", "CONFIRMED"]);
const RISKY_TAGS = new Set(["security", "cwe", "owasp", "sql", "cert", "concurrency"]);
const MAX_CANDIDATES = 25;
const MAX_JSON_SEARCH_DISTANCE = 100000; // Max 100KB per JSON structure search
const MAX_NESTING_DEPTH = 100; // Max 100 levels of nesting

/**
 * The deterministic safety rule. An issue is safe to hand to Tirion only when it is a small code
 * smell of at most major severity, open, with no security-flavoured tag. The triage agent can only
 * choose among these; the handoff step checks its picks against them again.
 */
export function isSafe(issue, limits) {
  return (
    issue.type === "CODE_SMELL" &&
    SAFE_SEVERITIES.has(issue.severity) &&
    OPEN_STATUSES.has(issue.status) &&
    effortMinutes(issue.effort) <= limits.maxEffortMinutes &&
    !(issue.tags ?? []).some((tag) => RISKY_TAGS.has(String(tag).toLowerCase()))
  );
}

/** Safe issues that were not handed over recently, cheapest first, capped. */
export function pickCandidates(issues, limits, alreadyHandedOff = new Set()) {
  return issues
    .filter((issue) => isSafe(issue, limits) && !alreadyHandedOff.has(issue.key))
    .sort(
      (a, b) =>
        effortMinutes(a.effort) - effortMinutes(b.effort) ||
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        a.key.localeCompare(b.key)
    )
    .slice(0, MAX_CANDIDATES)
    .map(({ key, rule, severity, type, component, line, message, effort, tags }) => ({
      key,
      rule,
      severity,
      type,
      component,
      line,
      message,
      effort,
      tags: tags ?? []
    }));
}

/** One line per candidate, in the format the offline triage model also reads. */
export function digestOf(candidates) {
  if (candidates.length === 0) return "(no safe candidates tonight)";
  return candidates
    .map(
      (issue) =>
        `- [${issue.key}] ${issue.severity} ${issue.rule} ${issue.component}:${issue.line ?? "?"} ` +
        `(${issue.effort}) ${issue.message}`
    )
    .join("\n");
}

/** Reads the triage agent's answer. Accepts {"picks":[...]}, a bare array, strings or {key} objects. */
export function parsePicks(text) {
  if (typeof text !== "string") return [];
  
  const candidates = [text];
  
  // Extract potential JSON objects/arrays by scanning for matching brackets.
  // Avoid catastrophic backtracking by using character-by-character depth counting
  // with early exit limits (max search distance and nesting depth).
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char !== '[' && char !== '{') continue;
    
    const closingChar = char === '[' ? ']' : '}';
    let depth = 1;
    let inString = false;
    let escapeNext = false;
    let j = i + 1;
    
    // Limit search distance to prevent O(n²) behavior with malformed input
    const searchLimit = Math.min(text.length, i + MAX_JSON_SEARCH_DISTANCE);
    
    while (j < searchLimit) {
      const c = text[j];
      
      if (escapeNext) {
        escapeNext = false;
        j++;
        continue;
      }
      
      if (c === '\\' && inString) {
        escapeNext = true;
        j++;
        continue;
      }
      
      if (c === '"') {
        inString = !inString;
        j++;
        continue;
      }
      
      if (!inString) {
        if (c === char) {
          depth++;
          // Early exit if nesting exceeds limit (real JSON rarely has >100 levels)
          if (depth > MAX_NESTING_DEPTH) break;
        } else if (c === closingChar) {
          depth--;
          if (depth === 0) {
            candidates.push(text.substring(i, j + 1));
            break;
          }
        }
      }
      
      j++;
    }
  }
  
  for (const candidate of candidates) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    const list = Array.isArray(parsed) ? parsed : parsed?.picks;
    if (!Array.isArray(list)) continue;
    return list
      .map((item) => (typeof item === "string" ? { key: item } : item))
      .filter((item) => item && typeof item.key === "string")
      .map((item) => ({ key: item.key, reason: typeof item.reason === "string" ? item.reason : "" }));
  }
  return [];
}

/** Keeps only picks that name a real candidate, once each, up to the nightly cap. */
export function validatePicks(picks, candidates, maxHandoffs) {
  const byKey = new Map(candidates.map((issue) => [issue.key, issue]));
  const seen = new Set();
  const accepted = [];
  const rejected = [];
  for (const pick of picks) {
    if (!byKey.has(pick.key) || seen.has(pick.key)) {
      rejected.push(pick.key);
      continue;
    }
    seen.add(pick.key);
    if (accepted.length >= maxHandoffs) {
      rejected.push(pick.key);
      continue;
    }
    accepted.push({ issue: byKey.get(pick.key), reason: pick.reason });
  }
  return { accepted, rejected };
}
