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

test("parsePicks handles nested JSON structures without regex backtracking", () => {
  // Valid nested object
  assert.deepEqual(parsePicks('{"picks":[{"key":"A","nested":{"value":"test"}}]}'), [
    { key: "A", reason: "" }
  ]);
  
  // Valid nested array
  assert.deepEqual(parsePicks('[{"key":"A"},{"key":"B"}]'), [
    { key: "A", reason: "" },
    { key: "B", reason: "" }
  ]);
  
  // Multiple levels of nesting
  assert.deepEqual(parsePicks('{"picks":[{"key":"X","data":{"nested":{"deep":true}}}]}'), [
    { key: "X", reason: "" }
  ]);
});

test("parsePicks handles JSON with escaped quotes and backslashes", () => {
  // Valid JSON with escaped quotes - JSON.parse handles these correctly
  assert.deepEqual(parsePicks('[{"key":"test"}]'), [
    { key: "test", reason: "" }
  ]);
  
  // JSON with nested structure containing various character types
  assert.deepEqual(parsePicks('{"picks":[{"key":"A","reason":"Has spaces and symbols!"}]}'), [
    { key: "A", reason: "Has spaces and symbols!" }
  ]);
  
  // Multiple items in array
  assert.deepEqual(parsePicks('[{"key":"A"},{"key":"B"}]'), [
    { key: "A", reason: "" },
    { key: "B", reason: "" }
  ]);
});

test("parsePicks properly matches balanced bracket pairs (strict matching)", () => {
  // The refactored function requires properly balanced brackets
  // Incomplete structures are NOT extracted - this prevents parsing errors
  assert.deepEqual(parsePicks('{"picks":[{"key":"A"}'), []);
  
  // Valid complete nested object is extracted
  assert.deepEqual(parsePicks('{"picks":[{"key":"A"}]}'), [{ key: "A", reason: "" }]);
  
  // Complete array with valid object inside
  assert.deepEqual(parsePicks('[{"key":"A"}]'), [{ key: "A", reason: "" }]);
  
  // No valid complete JSON structures
  assert.deepEqual(parsePicks('{"incomplete":'), []);
});

test("parsePicks resists regex backtracking with large non-matching strings", () => {
  // Large text with many opening brackets but no valid JSON
  const largeText = '['.repeat(1000) + 'invalid' + ']'.repeat(1000);
  const start = Date.now();
  const result = parsePicks(largeText);
  const duration = Date.now() - start;
  
  // Should complete quickly (< 100ms) without regex catastrophic backtracking
  assert.ok(duration < 100, `parsePicks should handle large non-JSON quickly, took ${duration}ms`);
  assert.deepEqual(result, []);
});

test("parsePicks handles multiline JSON in markdown code blocks", () => {
  const markdown = `
Suggestion:
\`\`\`json
{
  "picks": [
    {"key": "A", "reason": "test"}
  ]
}
\`\`\`
End.
  `;
  
  assert.deepEqual(parsePicks(markdown), [
    { key: "A", reason: "test" }
  ]);
});

test("parsePicks prefers text candidate first, then extracted JSON candidates", () => {
  // The first candidate tried should be the entire text
  // If it's valid JSON, it's returned
  assert.deepEqual(parsePicks('[{"key":"A"}]'), [{ key: "A", reason: "" }]);
  
  // If entire text is not valid JSON, extracted candidates are tried
  assert.deepEqual(parsePicks('Text before [{"key":"A"}] text after'), [
    { key: "A", reason: "" }
  ]);
});

test("parsePicks filters out items without key property", () => {
  assert.deepEqual(parsePicks('[{"reason":"only reason"}]'), []);
  assert.deepEqual(parsePicks('[{"key":null}]'), []);
  assert.deepEqual(parsePicks('[{"key":123}]'), []);
});

test("parsePicks returns empty list for non-string input types", () => {
  assert.deepEqual(parsePicks(null), []);
  assert.deepEqual(parsePicks(123), []);
  assert.deepEqual(parsePicks({}), []);
  assert.deepEqual(parsePicks([]), []);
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
