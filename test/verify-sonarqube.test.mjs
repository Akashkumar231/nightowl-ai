import assert from 'node:assert/strict';
import { test } from 'node:test';

// Test the sanitizeForLog function used in verify-sonarqube.mjs
function sanitizeForLog(value) {
  if (value === null || value === undefined) {
    return String(value);
  }
  return String(value)
    .replace(/[\r\n\x00-\x1f\x7f]/g, (char) => {
      // Replace control characters with [0xHH] notation
      return '[0x' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0') + ']';
    });
}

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
  assert.match(result, /\[0x[0-9A-F]{2}\]/g);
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
  // Verify newlines are gone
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

test('sanitizeForLog: escape sequence is properly padded', () => {
  const input = 'Control\x01Char';
  const result = sanitizeForLog(input);
  assert.equal(result, 'Control[0x01]Char');
  // Ensure two digits
  assert(!result.includes('[0x1]'));
});

test('sanitizeForLog: preserves regular whitespace', () => {
  const input = 'Line 1   Line 2';
  const result = sanitizeForLog(input);
  assert.equal(result, 'Line 1   Line 2');
});
