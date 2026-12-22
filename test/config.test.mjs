import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.mjs";

// Helper function to test SONAR_URL handling
function testSonarUrl(description, input, expected) {
  test(description, () => {
    const env = {
      ...(input !== undefined ? { SONAR_URL: input } : {}),
      SONAR_PROJECT_KEY: "test_project"
    };
    const config = loadConfig(env, ".");
    assert.equal(config.sonar.url, expected);
  });
}

// Test cases for SONAR_URL handling using the helper
const sonarUrlTestCases = [
  ["loadConfig strips trailing slashes from SONAR_URL", "https://sonarcloud.io/", "https://sonarcloud.io"],
  ["loadConfig strips multiple trailing slashes from SONAR_URL", "https://sonarcloud.io////", "https://sonarcloud.io"],
  ["loadConfig preserves URL without trailing slashes", "https://sonarcloud.io", "https://sonarcloud.io"],
  ["loadConfig returns undefined when SONAR_URL is undefined", undefined, undefined],
  ["loadConfig returns undefined when SONAR_URL is empty string", "", undefined],
  ["loadConfig returns undefined when SONAR_URL is whitespace only", "   ", undefined],
  ["loadConfig handles single trailing slash", "https://sonar.example.com/", "https://sonar.example.com"],
  ["loadConfig handles URL with path and trailing slash", "https://sonar.example.com/api/", "https://sonar.example.com/api"]
];

sonarUrlTestCases.forEach(([description, input, expected]) => {
  testSonarUrl(description, input, expected);
});

test("loadConfig defaults the autonomous scan duration to 1 hour", () => {
  const config = loadConfig({}, ".");
  assert.equal(config.nightShiftDurationHours, 1);
  assert.equal(config.nightShiftDurationHours * 60 * 60 * 1000, 3_600_000);
});

test("loadConfig honors NIGHT_SHIFT_DURATION_HOURS override", () => {
  const config = loadConfig({ NIGHT_SHIFT_DURATION_HOURS: "6" }, ".");
  assert.equal(config.nightShiftDurationHours, 6);
});

test("loadConfig falls back to 1 hour for an invalid NIGHT_SHIFT_DURATION_HOURS", () => {
  assert.equal(loadConfig({ NIGHT_SHIFT_DURATION_HOURS: "0" }, ".").nightShiftDurationHours, 1);
  assert.equal(loadConfig({ NIGHT_SHIFT_DURATION_HOURS: "abc" }, ".").nightShiftDurationHours, 1);
});
