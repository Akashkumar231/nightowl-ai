import { join } from "node:path";
import { readJson, utcStamp, writeJsonAtomic } from "./files.mjs";

const DAY_MS = 86_400_000;

export const scheduleFile = (stateDir) => join(stateDir, "schedule.json");

/** The most recent time of day `hourUtc` that is not after `now`. */
export function latestSlot(now, hourUtc) {
  const slot = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc);
  return new Date(slot > now.getTime() ? slot - DAY_MS : slot);
}

export const epochIdFor = (date) => `tech-debt-${utcStamp(date)}`;

/**
 * Creates the schedule file when it is missing. lastRunAt starts at the latest slot that has
 * passed, so the first tick does not run a night that is already over.
 */
export function initSchedule(stateDir, hourUtc, now = new Date()) {
  const existing = readJson(scheduleFile(stateDir));
  if (existing) return { created: false, schedule: existing };
  const schedule = { cadence: "daily", hourUtc, lastRunAt: latestSlot(now, hourUtc).toISOString() };
  writeJsonAtomic(scheduleFile(stateDir), schedule);
  return { created: true, schedule };
}

/**
 * Decides whether tonight's slot is due. Every call inside the same night names the same epoch,
 * so a repeated cron firing, or a restart, finds the same night's saved progress. Missed nights are
 * skipped: SonarQube is read as it is now, so one catch-up run is enough.
 */
export function checkDue(schedule, now = new Date()) {
  const slot = latestSlot(now, schedule.hourUtc);
  const lastRun = new Date(schedule.lastRunAt);
  if (slot.getTime() <= lastRun.getTime()) {
    return { due: false, reason: "not_due", nextRunAt: new Date(lastRun.getTime() + DAY_MS).toISOString() };
  }
  return { due: true, reason: "slot_elapsed", epoch: epochIdFor(slot), dueAt: slot.toISOString() };
}

export function markNightDone(stateDir, dueAt) {
  const schedule = readJson(scheduleFile(stateDir));
  if (!schedule || new Date(dueAt).getTime() <= new Date(schedule.lastRunAt).getTime()) return schedule;
  const updated = { ...schedule, lastRunAt: dueAt };
  writeJsonAtomic(scheduleFile(stateDir), updated);
  return updated;
}
