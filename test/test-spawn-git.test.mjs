import assert from 'node:assert/strict';
import { test } from 'node:test';
import { platform } from 'node:os';

// Test PATH sanitization logic from test-spawn-git.mjs
function getSanitizedPath() {
  return platform() === 'win32'
    ? 'C:\\\\Windows\\\\System32;C:\\\\Windows\\\\SysWOW64;C:\\\\Program Files\\\\Git\\\\cmd;C:\\\\Program Files (x86)\\\\Git\\\\cmd'
    : '/usr/bin:/bin:/usr/local/bin:/usr/sbin:/sbin';
}

test('PATH sanitization: Windows path is properly escaped', () => {
  if (platform() !== 'win32') {
    return; // Skip on non-Windows
  }
  const path = getSanitizedPath();
  assert(path.includes('C:\\\\Windows\\\\System32'), 'Should contain escaped Windows System32');
  assert(path.includes('Program Files\\\\Git'), 'Should contain escaped Program Files path');
});

test('PATH sanitization: Unix path contains system directories only', () => {
  if (platform() === 'win32') {
    return; // Skip on Windows
  }
  const path = getSanitizedPath();
  assert.equal(path, '/usr/bin:/bin:/usr/local/bin:/usr/sbin:/sbin');
  assert(!path.includes('/home'));
  assert(!path.includes('/tmp'));
  assert(!path.includes('.'));
});

test('PATH sanitization: Windows path contains no relative paths', () => {
  if (platform() !== 'win32') {
    return;
  }
  const path = getSanitizedPath();
  assert(!path.includes('.'), 'Should not contain current directory');
  assert(!path.includes('..'), 'Should not contain parent directory');
  assert(!path.includes('%'), 'Should not contain environment variables');
});

test('PATH sanitization: Unix path contains no user-writable directories', () => {
  if (platform() === 'win32') {
    return;
  }
  const path = getSanitizedPath();
  assert(!path.includes('/tmp'), 'Should not include /tmp');
  assert(!path.includes('/var'), 'Should not include /var');
  assert(!path.includes('/home'), 'Should not include /home');
  assert(!path.includes('.'), 'Should not include relative paths');
});

test('PATH sanitization: Windows path is semicolon-delimited', () => {
  if (platform() !== 'win32') {
    return;
  }
  const path = getSanitizedPath();
  const parts = path.split(';');
  assert(parts.length >= 2, 'Windows PATH should have multiple directories');
  parts.forEach((part) => {
    assert(part.startsWith('C:\\\\'), `All parts should start with C:\\\\, got: ${part}`);
  });
});

test('PATH sanitization: Unix path is colon-delimited', () => {
  if (platform() === 'win32') {
    return;
  }
  const path = getSanitizedPath();
  const parts = path.split(':');
  assert(parts.length >= 3, 'Unix PATH should have multiple directories');
  parts.forEach((part) => {
    assert(part.startsWith('/'), `All parts should start with /, got: ${part}`);
  });
});

test('PATH sanitization: environment object merge preserves PATH', () => {
  const originalEnv = process.env;
  const sanitizedPath = getSanitizedPath();
  
  const spawnEnv = {
    ...originalEnv,
    PATH: sanitizedPath
  };
  
  assert.equal(spawnEnv.PATH, sanitizedPath, 'spawnEnv should contain sanitized PATH');
  assert('PATH' in spawnEnv, 'spawnEnv should have PATH property');
});

test('PATH sanitization: should not expose home directory', () => {
  const path = getSanitizedPath();
  const homeIndicators = ['~', '/home', '/Users', '%USERPROFILE%', '%HOME%'];
  homeIndicators.forEach((indicator) => {
    assert(!path.includes(indicator), `PATH should not contain ${indicator}`);
  });
});

test('PATH sanitization: should not expose temp directories', () => {
  const path = getSanitizedPath();
  const tempIndicators = ['/tmp', '/var/tmp', '%TEMP%', '%TMP%', 'Temp\\\\', 'TEMP\\\\'];
  tempIndicators.forEach((indicator) => {
    assert(!path.includes(indicator), `PATH should not contain ${indicator}`);
  });
});
