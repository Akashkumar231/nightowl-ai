import assert from "node:assert/strict";
import { test } from "node:test";
import { BRIEF_FILE_NAME, captureChanges, maskSecrets, pathInside, pushBranch, stageAndCommit } from "../../src/integrations/git-ops.mjs";

const files = { "src/A.java": "new A\n", "src/New.java": "brand new\n", "bin.dat": "a\0b", [BRIEF_FILE_NAME]: "brief" };

/** A fake git: `status` lists what is "changed", `show HEAD:<file>` returns the original. */
function fakeGit(status, originals = { "src/A.java": "old A\n", "same.txt": "same\n" }) {
  const calls = [];
  const exec = async (command, args) => {
    calls.push(args.slice(2));
    if (args.includes("status")) return { stdout: status.join("\0") + "\0" };
    if (args.includes("show")) {
      const file = args.at(-1).replace("HEAD:", "");
      if (!(file in originals)) throw new Error("missing");
      return { stdout: originals[file] };
    }
    if (args.includes("rev-parse")) return { stdout: "abc123\n" };
    return { stdout: "" };
  };
  return { exec, calls };
}
const readFile = (path) => files[path.replaceAll("\\", "/").split("/worktree/")[1]];

test("captureChanges returns the real before/after content of changed and new files", async () => {
  const { exec } = fakeGit([" M src/A.java", "?? src/New.java", `?? ${BRIEF_FILE_NAME}`]);
  const result = await captureChanges("/worktree", { exec, readFile: (p) => readFile(p) });
  assert.deepEqual(result.files, [
    { file: "src/A.java", originalContent: "old A\n", newContent: "new A\n", isNew: false },
    { file: "src/New.java", originalContent: "", newContent: "brand new\n", isNew: true }
  ]);
  assert.deepEqual(result.rejected, []);
});

test("captureChanges reports no files when nothing changed and rejects deletions, renames and binaries", async () => {
  assert.deepEqual((await captureChanges("/worktree", { exec: fakeGit([]).exec, readFile })).files, []);
  const { exec } = fakeGit([" D old.txt", "R  renamed.txt", "old-name.txt", " M bin.dat"], { "bin.dat": "a" });
  const result = await captureChanges("/worktree", { exec, readFile: (p) => readFile(p) });
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.rejected.map((entry) => entry.reason), ["DELETION_NOT_SUPPORTED", "RENAME_NOT_SUPPORTED", "BINARY_NOT_SUPPORTED"]);
});

test("a file whose content equals HEAD is not a change", async () => {
  const { exec } = fakeGit([" M same.txt"]);
  const result = await captureChanges("/worktree", { exec, readFile: () => "same\n" });
  assert.deepEqual(result.files, []);
});

test("pathInside rejects absolute paths, traversal and .git", () => {
  assert.ok(pathInside("/work/wt", "src/A.java").endsWith("A.java"));
  for (const bad of ["/etc/passwd", "../x", "a/../../x", ".git/config", "", "a\0b", undefined]) {
    assert.throws(() => pathInside("/work/wt", bad), /Unsafe file path|escapes|points into/, String(bad));
  }
});

test("stageAndCommit stages exactly the approved files and refuses an empty list", async () => {
  const { exec, calls } = fakeGit([]);
  const sha = await stageAndCommit("/wt", ["src/A.java"], "msg", { exec });
  assert.equal(sha, "abc123");
  assert.deepEqual(calls[0], ["add", "--", "src/A.java"]);
  assert.ok(calls[1].includes("commit"));
  await assert.rejects(stageAndCommit("/wt", [], "msg", { exec }), /Nothing to commit/);
});

test("pushBranch masks the token in a failure and never puts it in the arguments", async () => {
  let args;
  await assert.rejects(
    pushBranch("/wt", "fix/sonarqube-AX-1", { secrets: ["ghp_supersecrettoken1234"], exec: async (c, a) => { args = a; throw new Error("remote: bad credentials ghp_supersecrettoken1234"); } }),
    (error) => !error.message.includes("ghp_supersecrettoken1234") && error.message.includes("***")
  );
  assert.deepEqual(args.slice(2), ["push", "--set-upstream", "origin", "fix/sonarqube-AX-1"]);
});

test("maskSecrets ignores short or missing values", () => {
  assert.equal(maskSecrets("a b c", ["b", undefined, null]), "a b c");
  assert.equal(maskSecrets("token=abcdef1", ["abcdef1"]), "token=***");
});
