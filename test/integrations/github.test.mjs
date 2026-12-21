import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseGitHubRepo,
  getRepositoryCloneUrl
} from "../../src/integrations/github.mjs";

test("parseGitHubRepo parses owner/repo format", () => {
  const result = parseGitHubRepo("nodejs/node");
  assert.deepEqual(result, { owner: "nodejs", repo: "node" });
});

test("parseGitHubRepo parses full GitHub URL", () => {
  const result = parseGitHubRepo("https://github.com/torvalds/linux");
  assert.deepEqual(result, { owner: "torvalds", repo: "linux" });
});

test("parseGitHubRepo parses URL with .git suffix", () => {
  const result = parseGitHubRepo("https://github.com/rust-lang/rust.git");
  assert.deepEqual(result, { owner: "rust-lang", repo: "rust" });
});

test("parseGitHubRepo rejects empty string", () => {
  assert.throws(() => parseGitHubRepo(""), /repository identifier required/i);
});

test("parseGitHubRepo rejects invalid owner/repo format", () => {
  assert.throws(
    () => parseGitHubRepo("invalid-no-slash"),
    /unsupported repository format/i
  );
});

test("parseGitHubRepo rejects malformed owner/repo", () => {
  assert.throws(
    () => parseGitHubRepo("/repo"),
    /invalid repository format/i
  );
});

test("parseGitHubRepo rejects invalid GitHub URL", () => {
  assert.throws(
    () => parseGitHubRepo("https://gitlab.com/user/repo"),
    /unsupported repository format/i
  );
});

test("getRepositoryCloneUrl builds correct HTTPS URL", () => {
  const url = getRepositoryCloneUrl({ owner: "future-agi", repo: "omega" });
  assert.equal(url, "https://github.com/future-agi/omega.git");
});

test("getRepositoryCloneUrl handles special characters in repo names", () => {
  const url = getRepositoryCloneUrl({ owner: "my-org", repo: "my-repo" });
  assert.equal(url, "https://github.com/my-org/my-repo.git");
});
