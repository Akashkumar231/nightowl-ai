/**
 * Sanitize user input for safe logging
 * Prevents log injection attacks by removing/encoding control characters
 * 
 * @param {any} value - The value to sanitize for logging
 * @returns {string} - Sanitized string safe for logging
 */
export function sanitizeForLog(value) {
  if (value === null || value === undefined) {
    return String(value);
  }
  
  return String(value)
    .replace(/[\r\n\x00-\x1f\x7f]/g, (char) => {
      // Replace control characters with [0xHH] notation for transparency
      return '[0x' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0') + ']';
    });
}

/**
 * Get a sanitized PATH for child process environment
 * Uses only fixed system directories, no user-writable or inherited untrusted paths
 * 
 * @param {string} platform - Platform identifier ('win32' or other)
 * @returns {string} - Sanitized PATH string
 */
export function getSanitizedPath(platform) {
  if (platform === 'win32') {
    // Windows: use System32, SysWOW64, and Git paths only
    return 'C:\\Windows\\System32;C:\\Windows\\SysWOW64;C:\\Program Files\\Git\\cmd;C:\\Program Files (x86)\\Git\\cmd';
  }
  // POSIX: use standard system directories only
  return '/usr/bin:/bin:/usr/local/bin:/usr/sbin:/sbin';
}

/**
 * Create a sanitized environment object for child process spawning
 * Preserves most environment variables but overrides PATH with sanitized version
 * 
 * @param {object} baseEnv - Base environment object (usually process.env)
 * @param {string} platform - Platform identifier ('win32' or other)
 * @returns {object} - Environment object with sanitized PATH
 */
export function createSanitizedEnv(baseEnv, platform) {
  return {
    ...baseEnv,
    PATH: getSanitizedPath(platform)
  };
}
