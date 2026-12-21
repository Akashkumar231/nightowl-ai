import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkDue, initSchedule, latestSlot, markNightDone } from "../src/schedule.mjs";

const at = (iso) => new Date(iso);

test("latestSlot picks today's slot once passed, yesterday's before it", () => {
  assert.equal(latestSlot(at("2026-09-23T03:00:00Z"), 2).toISOString(), "2026-09-23T02:00:00.000Z");
  assert.equal(latestSlot(at("2026-09-23T01:00:00Z"), 2).toISOString(), "2026-09-22T02:00:00.000Z");
});

test("schedule: not due, due once, same epoch on repeated firings, then not due after the night is done", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightowl-schedule-"));
  try {
    const { created, schedule } = initSchedule(dir, 2, at("2026-09-23T01:45:00Z"));
    assert.equal(created, true);
    assert.equal(initSchedule(dir, 2, at("2026-09-23T01:45:00Z")).created, false);

    assert.equal(checkDue(schedule, at("2026-09-23T01:50:00Z")).due, false);

    const first = checkDue(schedule, at("2026-09-23T02:00:04Z"));
    const second = checkDue(schedule, at("2026-09-23T02:15:00Z"));
    assert.equal(first.due, true);
    assert.equal(first.epoch, second.epoch);

    const updated = markNightDone(dir, first.dueAt);
    assert.equal(updated.lastRunAt, "2026-09-23T02:00:00.000Z");
    assert.equal(checkDue(updated, at("2026-09-23T14:00:00Z")).due, false);
    assert.notEqual(checkDue(updated, at("2026-09-24T02:00:07Z")).epoch, first.epoch);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
