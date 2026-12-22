import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeForLog, getSanitizedPath, createSanitizedEnv } from '../src/sanitize.mjs';

// Shared test helper for sanitizeForLog
function testSanitizeForLog(description, input, expectedOutput, extraAssertion = null) {
  test(description, () => {
    const result = sanitizeForLog(input);
    assert.equal(result, expectedOutput);
    if (extraAssertion) extraAssertion(result);
  });
}

// Parameterized tests for sanitizeForLog
const sanitizeTestCases = [
  ['sanitizeForLog: normal string unchanged', 'This is a normal message', 'This is a normal message', null],
  ['sanitizeForLog: removes newline character', 'First line\nSecond line', 'First line[0x0A]Second line', (r) => assert(!r.includes('\n'))],
  ['sanitizeForLog: removes carriage return character', 'Line\rReturn', 'Line[0x0D]Return', (r) => assert(!r.includes('\r'))],
  ['sanitizeForLog: removes null bytes', 'Before\x00After', 'Before[0x00]After', (r) => assert(!r.includes('\x00'))],
  ['sanitizeForLog: removes all control characters', 'Text\x01\x02\x03', 'Text[0x01][0x02][0x03]', null],
  ['sanitizeForLog: removes DEL character (0x7F)', 'Text\x7FMore', 'Text[0x7F]More', null],
  ['sanitizeForLog: handles log injection attempt with newlines', 'Normal\n[ERROR] FAKE ERROR\nNormal', 'Normal[0x0A][ERROR] FAKE ERROR[0x0A]Normal', (r) => assert(!r.includes('\n'))],
  ['sanitizeForLog: handles mixed control characters', 'Log\r\nEntry\t\x00End', 'Log[0x0D][0x0A]Entry[0x09][0x00]End', null],
  ['sanitizeForLog: handles null input', null, 'null', null],
  ['sanitizeForLog: handles undefined input', undefined, 'undefined', null],
  ['sanitizeForLog: empty string unchanged', '', '', null],
  ['sanitizeForLog: special characters preserved', 'File: /path/to/file.txt (100%) [PASS] #1 @user $cost &data', 'File: /path/to/file.txt (100%) [PASS] #1 @user $cost &data', null],
  ['sanitizeForLog: hex encoding is uppercase', 'Test\nString', 'Test[0x0A]String', (r) => assert.match(r, /\[0x0A\]/) && !r.includes('[0x0a]')],
];

sanitizeTestCases.forEach(([desc, input, expected, assertion]) => {
  testSanitizeForLog(desc, input, expected, assertion);
});

// Tests for getSanitizedPath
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

// Tests for createSanitizedEnv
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
