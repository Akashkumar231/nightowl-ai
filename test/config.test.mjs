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

test("loadConfig defaults the autonomous scan duration to 15 minutes", () => {
  const config = loadConfig({}, ".");
  assert.equal(config.nightShiftDurationMinutes, 15);
  assert.equal(config.nightShiftDurationMinutes * 60 * 1000, 900_000);
});

test("loadConfig honors NIGHT_SHIFT_DURATION_MINUTES override", () => {
  assert.equal(loadConfig({ NIGHT_SHIFT_DURATION_MINUTES: "60" }, ".").nightShiftDurationMinutes, 60);
});

test("loadConfig still honors legacy NIGHT_SHIFT_DURATION_HOURS", () => {
  assert.equal(loadConfig({ NIGHT_SHIFT_DURATION_HOURS: "6" }, ".").nightShiftDurationMinutes, 360);
});

test("NIGHT_SHIFT_DURATION_MINUTES takes precedence over NIGHT_SHIFT_DURATION_HOURS", () => {
  const env = { NIGHT_SHIFT_DURATION_MINUTES: "30", NIGHT_SHIFT_DURATION_HOURS: "6" };
  assert.equal(loadConfig(env, ".").nightShiftDurationMinutes, 30);
});

test("loadConfig falls back to 15 minutes for invalid duration values", () => {
  for (const bad of ["0", "-5", "abc", ""]) {
    assert.equal(loadConfig({ NIGHT_SHIFT_DURATION_MINUTES: bad }, ".").nightShiftDurationMinutes, 15);
    assert.equal(loadConfig({ NIGHT_SHIFT_DURATION_HOURS: bad }, ".").nightShiftDurationMinutes, 15);
  }
});
