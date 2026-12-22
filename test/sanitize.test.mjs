import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeForLog, getSanitizedPath, createSanitizedEnv } from '../src/sanitize.mjs';

test('sanitizeForLog: normal string unchanged', () => {
  const input = 'This is a normal message';
  assert.equal(sanitizeForLog(input), 'This is a normal message');
});

test('sanitizeForLog: removes newline character', () => {
  const input = 'First line\nSecond line';
  const result = sanitizeForLog(input);
  assert.equal(result, 'First line[0x0A]Second line');
  assert(!result.includes('\n'));
});

test('sanitizeForLog: removes carriage return character', () => {
  const input = 'Line\rReturn';
  const result = sanitizeForLog(input);
  assert.equal(result, 'Line[0x0D]Return');
  assert(!result.includes('\r'));
});

test('sanitizeForLog: removes null bytes', () => {
  const input = 'Before\x00After';
  const result = sanitizeForLog(input);
  assert.equal(result, 'Before[0x00]After');
  assert(!result.includes('\x00'));
});

test('sanitizeForLog: removes all control characters', () => {
  const input = 'Text\x01\x02\x03';
  const result = sanitizeForLog(input);
  assert.equal(result, 'Text[0x01][0x02][0x03]');
});

test('sanitizeForLog: removes DEL character (0x7F)', () => {
  const input = 'Text\x7FMore';
  const result = sanitizeForLog(input);
  assert.equal(result, 'Text[0x7F]More');
});

test('sanitizeForLog: handles log injection attempt with newlines', () => {
  const malicious = 'Normal\n[ERROR] FAKE ERROR\nNormal';
  const sanitized = sanitizeForLog(malicious);
  assert.equal(sanitized, 'Normal[0x0A][ERROR] FAKE ERROR[0x0A]Normal');
  assert(!sanitized.includes('\n'));
});

test('sanitizeForLog: handles mixed control characters', () => {
  const input = 'Log\r\nEntry\t\x00End';
  const result = sanitizeForLog(input);
  assert.equal(result, 'Log[0x0D][0x0A]Entry[0x09][0x00]End');
});

test('sanitizeForLog: handles null input', () => {
  const result = sanitizeForLog(null);
  assert.equal(result, 'null');
});

test('sanitizeForLog: handles undefined input', () => {
  const result = sanitizeForLog(undefined);
  assert.equal(result, 'undefined');
});

test('sanitizeForLog: empty string unchanged', () => {
  const result = sanitizeForLog('');
  assert.equal(result, '');
});

test('sanitizeForLog: special characters preserved', () => {
  const input = 'File: /path/to/file.txt (100%) [PASS] #1 @user $cost &data';
  const result = sanitizeForLog(input);
  assert.equal(result, input);
});

test('sanitizeForLog: hex encoding is uppercase', () => {
  const input = 'Test\nString';
  const result = sanitizeForLog(input);
  assert.match(result, /\[0x0A\]/);
  assert(!result.includes('[0x0a]'));
});

test('getSanitizedPath: Windows path is properly formatted', () => {
  const path = getSanitizedPath('win32');
  assert(path.includes('Windows') && path.includes('System32'), 'Should contain Windows System32');
  assert(path.includes('Git'), 'Should contain Git path');
  assert(!path.includes('..'));
  assert(!path.includes('.'));
});

test('getSanitizedPath: Unix path contains system directories only', () => {
  const path = getSanitizedPath('posix');
  assert.equal(path, '/usr/bin:/bin:/usr/local/bin:/usr/sbin:/sbin');
  assert(!path.includes('/home'));
  assert(!path.includes('/tmp'));
  assert(!path.includes('.'));
});

test('getSanitizedPath: Windows path is semicolon-delimited', () => {
  const path = getSanitizedPath('win32');
  const parts = path.split(';');
  assert(parts.length >= 2, 'Windows PATH should have multiple directories');
  parts.forEach((part) => {
    assert(part.includes('Windows') || part.includes('Git'), `All parts should contain Windows or Git, got: ${part}`);
  });
});

test('getSanitizedPath: Unix path is colon-delimited', () => {
  const path = getSanitizedPath('posix');
  const parts = path.split(':');
  assert(parts.length >= 3);
  parts.forEach((part) => {
    assert(part.startsWith('/'));
  });
});

test('createSanitizedEnv: returns object with sanitized PATH', () => {
  const baseEnv = { USER: 'testuser', HOME: '/home/testuser', PATH: '/bad/path' };
  const sanitized = createSanitizedEnv(baseEnv, 'posix');
  
  assert.equal(sanitized.USER, 'testuser');
  assert.equal(sanitized.HOME, '/home/testuser');
  assert.equal(sanitized.PATH, '/usr/bin:/bin:/usr/local/bin:/usr/sbin:/sbin');
  assert(!sanitized.PATH.includes('/bad/path'));
});

test('createSanitizedEnv: Windows environment has correct PATH', () => {
  const baseEnv = { TEMP: 'C:\\Temp', PATH: 'C:\\Windows\\System32' };
  const sanitized = createSanitizedEnv(baseEnv, 'win32');
  
  assert(sanitized.PATH.includes('Windows') && sanitized.PATH.includes('System32'));
  assert(sanitized.PATH.includes('Git'));
  assert.equal(sanitized.TEMP, 'C:\\Temp');
});

test('createSanitizedEnv: does not expose untrusted PATH', () => {
  const maliciousEnv = {
    PATH: '/tmp:/home/attacker:.',
    HOME: '/home/attacker'
  };
  const sanitized = createSanitizedEnv(maliciousEnv, 'posix');
  
  assert.equal(sanitized.PATH, '/usr/bin:/bin:/usr/local/bin:/usr/sbin:/sbin');
  assert(!sanitized.PATH.includes('/tmp'));
  assert(!sanitized.PATH.includes('/home/attacker'));
  assert(!sanitized.PATH.includes('.'));
});
