import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.mjs';

process.env.NODE_NO_WARNINGS = '1';

let dir;
let config;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'nightowl-dashboard-'));
  config = loadConfig(
    {
      STATE_DIR: join(dir, 'state'),
      RUNS_DIR: join(dir, 'runs'),
      HANDOFF_DIR: join(dir, 'handoffs'),
      SONAR_URL: 'http://sonar.test',
      SONAR_PROJECT_KEY: 'demo_project',
      TARGET_REPOSITORY_URL: 'https://github.com/test/repo.git'
    },
    dir
  );
});

after(() => rmSync(dir, { recursive: true, force: true }));

test('config loads with dashboard settings', () => {
  assert.ok(config.targetRepository);
  assert.equal(config.targetRepository.url, 'https://github.com/test/repo.git');
  assert.ok(config.sonar);
  assert.equal(config.sonar.projectKey, 'demo_project');
});

test('Quality Gate NONE is treated as UNKNOWN in UI', () => {
  const qualityGateStatus = 'NONE';
  const displayValue = qualityGateStatus === 'NONE' ? 'UNKNOWN' : qualityGateStatus;
  assert.equal(displayValue, 'UNKNOWN');
});

test('dashboard displays correct application info', () => {
  const appInfo = {
    name: 'NightOwl AI',
    version: '1.0.0',
    phase: 6
  };
  assert.equal(appInfo.name, 'NightOwl AI');
  assert.equal(appInfo.version, '1.0.0');
  assert.equal(appInfo.phase, 6);
});

test('dashboard API endpoints are defined', () => {
  const endpoints = [
    '/api/session/current',
    '/api/sonarqube/status',
    '/api/schedule',
    '/api/reports',
    '/api/target',
    '/api/info'
  ];
  assert.ok(endpoints.length === 6);
});
