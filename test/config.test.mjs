import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.mjs";

test("loadConfig strips trailing slashes from SONAR_URL", () => {
  const env = {
    SONAR_URL: "https://sonarcloud.io/",
    SONAR_PROJECT_KEY: "test_project"
  };
  const config = loadConfig(env, ".");
  assert.equal(config.sonar.url, "https://sonarcloud.io");
});

test("loadConfig strips multiple trailing slashes from SONAR_URL", () => {
  const env = {
    SONAR_URL: "https://sonarcloud.io////",
    SONAR_PROJECT_KEY: "test_project"
  };
  const config = loadConfig(env, ".");
  assert.equal(config.sonar.url, "https://sonarcloud.io");
});

test("loadConfig preserves URL without trailing slashes", () => {
  const env = {
    SONAR_URL: "https://sonarcloud.io",
    SONAR_PROJECT_KEY: "test_project"
  };
  const config = loadConfig(env, ".");
  assert.equal(config.sonar.url, "https://sonarcloud.io");
});

test("loadConfig returns undefined when SONAR_URL is undefined", () => {
  const env = {
    SONAR_PROJECT_KEY: "test_project"
  };
  const config = loadConfig(env, ".");
  assert.equal(config.sonar.url, undefined);
});

test("loadConfig returns undefined when SONAR_URL is empty string", () => {
  const env = {
    SONAR_URL: "",
    SONAR_PROJECT_KEY: "test_project"
  };
  const config = loadConfig(env, ".");
  assert.equal(config.sonar.url, undefined);
});

test("loadConfig returns undefined when SONAR_URL is whitespace only", () => {
  const env = {
    SONAR_URL: "   ",
    SONAR_PROJECT_KEY: "test_project"
  };
  const config = loadConfig(env, ".");
  assert.equal(config.sonar.url, undefined);
});

test("loadConfig handles single trailing slash", () => {
  const env = {
    SONAR_URL: "https://sonar.example.com/",
    SONAR_PROJECT_KEY: "test_project"
  };
  const config = loadConfig(env, ".");
  assert.equal(config.sonar.url, "https://sonar.example.com");
});

test("loadConfig handles URL with path and trailing slash", () => {
  const env = {
    SONAR_URL: "https://sonar.example.com/api/",
    SONAR_PROJECT_KEY: "test_project"
  };
  const config = loadConfig(env, ".");
  assert.equal(config.sonar.url, "https://sonar.example.com/api");
});
