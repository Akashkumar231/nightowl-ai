import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TirionError,
  assertIsolatedWorktree,
  assertTargetAllowed,
  generateChangesWithTirion,
  runTirion,
  substituteArgs,
  tirionEnvironment
} from "../../src/integrations/tirion-worker.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = { command: "tirion", args: ["--prompt", "@{brief}"], worktreePath: "/w/wt", briefPath: "/w/wt/.tirion-brief.md", issueKey: "AX-1" };

const failure = (props) => Object.assign(new Error("Command failed"), props);

test("runTirion passes the substituted arguments and runs in the worktree", async () => {
  let seen;
  const result = await runTirion(base, {
    env: {},
    exec: async (command, args, options) => {
      seen = { command, args, cwd: options.cwd, timeout: options.timeout };
      return { stdout: "done" };
    }
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(seen, { command: "tirion", args: ["--prompt", "@/w/wt/.tirion-brief.md"], cwd: "/w/wt", timeout: 600000 });
});

test("a Tirion exit code of 1 is a failed run, not a decline or a rejection", async () => {
  await assert.rejects(
    runTirion(base, { env: {}, exec: async () => { throw failure({ code: 1, stderr: "not signed in" }); } }),
    (error) => error instanceof TirionError && error.code === "TIRION_FAILED" && /exited with code 1/.test(error.message) && /not signed in/.test(error.message)
  );
});

test("an unavailable executable and a timeout are reported as such", async () => {
  await assert.rejects(runTirion(base, { env: {}, exec: async () => { throw failure({ code: "ENOENT" }); } }), (e) => e.code === "TIRION_UNAVAILABLE");
  await assert.rejects(runTirion(base, { env: {}, exec: async () => { throw failure({ killed: true, signal: "SIGTERM" }); } }), (e) => e.code === "TIRION_TIMEOUT");
  await assert.rejects(runTirion({ ...base, command: undefined }, { env: {}, exec: async () => ({}) }), (e) => e.code === "CONFIG_MISSING");
});

test("Tirion's error text never carries a secret value from the environment", async () => {
  const env = { OPENAI_API_KEY: "sk-secret-value-123456" };
  await assert.rejects(
    runTirion(base, { env, exec: async () => { throw failure({ code: 2, stderr: "bad key sk-secret-value-123456" }); } }),
    (error) => !error.message.includes("sk-secret-value-123456") && error.message.includes("***")
  );
});

test("Tirion does not inherit the GitHub, SonarCloud or PAT credentials", () => {
  const env = tirionEnvironment({ GH_TOKEN: "a", GITHUB_TOKEN: "b", SONAR_TOKEN: "c", SPRINGPETCLINIC_PAT: "d", PATH: "/bin" });
  assert.deepEqual(env, { PATH: "/bin" });
});

test("substituteArgs fills every placeholder occurrence and defaults to the brief", () => {
  assert.deepEqual(substituteArgs(["{brief}", "{repo}:{repo}", "{issue}"], { briefPath: "B", worktreePath: "R", issueKey: "K" }), ["B", "R:R", "K"]);
  assert.deepEqual(substituteArgs(undefined, { briefPath: "B", worktreePath: "R", issueKey: "K" }), ["B"]);
});

test("the target repository must be named and must not be NightOwl's own", () => {
  assert.throws(() => assertTargetAllowed({ targetRepo: undefined }), (e) => e.code === "CONFIG_MISSING");
  assert.throws(() => assertTargetAllowed({ targetRepo: "Me/NightOwl-AI", selfRepo: "me/nightowl-ai" }), (e) => e.code === "TARGET_IS_SELF");
  assert.doesNotThrow(() => assertTargetAllowed({ targetRepo: "me/petclinic", selfRepo: "me/nightowl-ai" }));
});

const gitExec = ({ top, origin }) => async (command, args) => {
  if (args.includes("--show-toplevel")) return { stdout: `${top}\n` };
  if (args.includes("get-url")) return { stdout: `${origin}\n` };
  throw new Error(`unexpected git call ${args.join(" ")}`);
};
const isolation = { worktreePath: "/work/repos/n1/K/wt", appRoot: "/work/app", targetRepo: "me/petclinic", selfRepo: "me/nightowl-ai" };

test("Tirion runs only in a worktree that is its own checkout of the target repository", async () => {
  const ok = await assertIsolatedWorktree(isolation, { exec: gitExec({ top: "/work/repos/n1/K/wt", origin: "https://github.com/me/petclinic.git" }) });
  assert.equal(ok.origin, "https://github.com/me/petclinic.git");

  // git resolved the NightOwl checkout instead: the worktree folder is not a repository of its own.
  await assert.rejects(
    assertIsolatedWorktree(isolation, { exec: gitExec({ top: "/work/app", origin: "https://github.com/me/nightowl-ai.git" }) }),
    (e) => e.code === "ISOLATION_VIOLATION"
  );
  await assert.rejects(
    assertIsolatedWorktree(isolation, { exec: gitExec({ top: "/work/repos/n1/K/wt", origin: "https://github.com/me/other.git" }) }),
    (e) => e.code === "ISOLATION_VIOLATION"
  );
  await assert.rejects(
    assertIsolatedWorktree({ ...isolation, worktreePath: "/work/app" }, { exec: gitExec({ top: "/work/app", origin: "https://github.com/me/petclinic.git" }) }),
    (e) => e.code === "ISOLATION_VIOLATION"
  );
  await assert.rejects(
    assertIsolatedWorktree({ ...isolation, targetRepo: "me/nightowl-ai" }, { exec: gitExec({ top: "/work/repos/n1/K/wt", origin: "https://github.com/me/nightowl-ai.git" }) }),
    (e) => e.code === "TARGET_IS_SELF"
  );
});

test("generateChangesWithTirion checks isolation first, then runs Tirion in the worktree and captures the changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nightowl-gen-"));
  try {
    const order = [];
    const result = await generateChangesWithTirion(
      { issue: { key: "AX-1", rule: "r", severity: "MINOR", type: "CODE_SMELL", effort: "5min", component: "a", message: "m" }, context: { epoch: "n1", gateStatus: "OK" }, worktreePath: dir, tirion: { command: "tirion", args: ["{brief}"], timeoutMs: 1000 }, appRoot: "/app", targetRepo: "me/petclinic", selfRepo: "me/nightowl-ai" },
      {
        assertIsolated: async () => order.push("isolated"),
        runTirion: async (options) => { order.push(`tirion:${options.worktreePath === dir}`); },
        captureChanges: async () => { order.push("captured"); return { files: [{ file: "a.js", originalContent: "x", newContent: "y", isNew: false }], rejected: [] }; }
      }
    );
    assert.deepEqual(order, ["isolated", "tirion:true", "captured"]);
    assert.equal(result.files.length, 1);
    assert.match(result.brief, /Fix SonarQube issue AX-1/);

    // An isolation failure stops everything before Tirion starts.
    await assert.rejects(
      generateChangesWithTirion({ issue: { key: "AX-1" }, context: {}, worktreePath: dir, tirion: { command: "tirion" } }, {
        assertIsolated: async () => { throw new TirionError("ISOLATION_VIOLATION", "no"); },
        runTirion: async () => { assert.fail("Tirion must not run"); }
      }),
      (e) => e.code === "ISOLATION_VIOLATION"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
