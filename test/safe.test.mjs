import assert from "node:assert/strict";
import { test } from "node:test";
import { isSafe, parsePicks, pickCandidates, validatePicks } from "../src/safe.mjs";
import { effortMinutes } from "../src/sonar.mjs";

const limits = { maxEffortMinutes: 30, maxHandoffs: 2 };
const issue = (overrides) => ({
  key: "K1",
  rule: "javascript:S1481",
  severity: "MINOR",
  type: "CODE_SMELL",
  status: "OPEN",
  component: "p:src/a.js",
  line: 1,
  message: "m",
  effort: "5min",
  tags: [],
  ...overrides
});

test("effortMinutes parses SonarQube effort strings", () => {
  assert.equal(effortMinutes("5min"), 5);
  assert.equal(effortMinutes("1h30min"), 90);
  assert.equal(effortMinutes("1d"), 480);
  assert.equal(effortMinutes(undefined), Number.POSITIVE_INFINITY);
  assert.equal(effortMinutes("soon"), Number.POSITIVE_INFINITY);
  assert.equal(effortMinutes(""), Number.POSITIVE_INFINITY);
});

test("isSafe accepts a small open code smell", () => {
  assert.equal(isSafe(issue({}), limits), true);
});

test("isSafe rejects risky issues", () => {
  assert.equal(isSafe(issue({ type: "VULNERABILITY" }), limits), false);
  assert.equal(isSafe(issue({ type: "BUG" }), limits), false);
  assert.equal(isSafe(issue({ severity: "CRITICAL" }), limits), false);
  assert.equal(isSafe(issue({ severity: "BLOCKER" }), limits), false);
  assert.equal(isSafe(issue({ status: "RESOLVED" }), limits), false);
  assert.equal(isSafe(issue({ effort: "2h" }), limits), false);
  assert.equal(isSafe(issue({ effort: undefined }), limits), false);
  assert.equal(isSafe(issue({ tags: ["SQL"] }), limits), false);
});

test("pickCandidates filters, skips recent handoffs, and sorts cheapest first", () => {
  const issues = [
    issue({ key: "B", effort: "10min" }),
    issue({ key: "A", effort: "2min" }),
    issue({ key: "C", effort: "1min" }),
    issue({ key: "D", type: "BUG" })
  ];
  const picked = pickCandidates(issues, limits, new Set(["C"]));
  assert.deepEqual(
    picked.map((item) => item.key),
    ["A", "B"]
  );
});

test("parsePicks reads objects, arrays, strings and text around JSON", () => {
  assert.deepEqual(parsePicks('{"picks":[{"key":"A","reason":"r"}]}'), [{ key: "A", reason: "r" }]);
  assert.deepEqual(parsePicks('["A","B"]'), [
    { key: "A", reason: "" },
    { key: "B", reason: "" }
  ]);
  assert.deepEqual(parsePicks('Sure! {"picks":[{"key":"A"}]} Done.'), [{ key: "A", reason: "" }]);
  assert.deepEqual(parsePicks("no json here"), []);
  assert.deepEqual(parsePicks(undefined), []);
});

test("validatePicks drops unknown, duplicate and over-cap picks", () => {
  const candidates = [issue({ key: "A" }), issue({ key: "B" }), issue({ key: "C" })];
  const picks = [{ key: "A" }, { key: "A" }, { key: "ZZ" }, { key: "B" }, { key: "C" }];
  const { accepted, rejected } = validatePicks(picks, candidates, 2);
  assert.deepEqual(
    accepted.map((entry) => entry.issue.key),
    ["A", "B"]
  );
  assert.deepEqual(rejected, ["A", "ZZ", "C"]);
});
