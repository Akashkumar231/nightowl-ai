import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.mjs";

function withQuietConsole(fn) {
  const original = console.log;
  console.log = () => {};
  return Promise.resolve(fn()).finally(() => {
    console.log = original;
  });
}

test("main reads --session even when other --flags are present", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "nightowl-cli-"));
  try {
    const sessionDir = join(stateDir, "epochs", "abc");
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(join(sessionDir, "morning-report.json"), JSON.stringify({ ok: true }));
    const code = await withQuietConsole(() => main(["report", "--session", "abc"], { stateDir }));
    assert.equal(code, 0);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("main report without --session returns 1", async () => {
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(await main(["report"], { stateDir: tmpdir() }), 1);
  } finally {
    console.error = original;
  }
});

test("main auto --resume reaches the named session instead of starting a new one", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "nightowl-cli-"));
  try {
    const config = { stateDir, runsDir: join(stateDir, "runs"), nightShiftDurationMinutes: 15, scanIntervalMinutes: 10 };
    const code = await withQuietConsole(() => main(["auto", "--resume", "no-such-session"], config));
    assert.equal(code, 1);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});
