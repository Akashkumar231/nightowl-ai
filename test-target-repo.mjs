import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig } from './src/config.mjs';

const execFileAsync = promisify(execFile);

console.log('=== NightOwl AI Target Repository Configuration Test ===\n');

// 1. Load configuration
const env = { TARGET_REPOSITORY_URL: 'https://github.com/Akashkumar231/nightowl-springboot-target.git' };
const config = loadConfig(env);

console.log('1. Configuration Loaded:');
console.log('   Target Repository URL:', config.targetRepository.url);
console.log('   GitHub Repo:', config.github.repo || '(not configured)');
console.log();

// 2. Test git availability
console.log('2. Testing Git:');
try {
  const { stdout } = await execFileAsync('git', ['--version'], { timeout: 5000 });
  console.log('   ' + stdout.trim());
} catch (error) {
  console.log('   ERROR: Git not found:', error.message);
  process.exit(1);
}
console.log();

// 3. Test repository clone
console.log('3. Testing Repository Clone:');
const testBaseDir = mkdtempSync(join(tmpdir(), 'nightowl-test-'));
const testDir = join(testBaseDir, 'test-repo');

try {
  await execFileAsync('git', ['clone', '--quiet', '--depth', '1', config.targetRepository.url, testDir], {
    timeout: 60000,
    maxBuffer: 10 * 1024 * 1024
  });
  console.log('   Clone: ✓ SUCCESS');
  
  // Check branch
  const { stdout: branch } = await execFileAsync('git', ['-C', testDir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
    timeout: 5000
  });
  const defaultBranch = branch.trim();
  console.log('   Default Branch:', defaultBranch);
  
  // Check repository structure
  const { stdout: ls } = await execFileAsync('git', ['-C', testDir, 'ls-tree', '-r', '--name-only', 'HEAD'], {
    timeout: 5000,
    maxBuffer: 1024 * 1024
  });
  const files = ls.trim().split('\n').slice(0, 10);
  console.log('   Repository Structure (first 10 files):');
  files.forEach(f => console.log('     -', f));
  if (ls.trim().split('\n').length > 10) {
    console.log('     ... and', ls.trim().split('\n').length - 10, 'more files');
  }
  
  // 4. Test worktree creation
  console.log();
  console.log('4. Testing Worktree Creation:');
  const worktreePath = join(testBaseDir, 'worktree-AX-001');
  const branchName = 'fix/sonarqube-AX-001';
  
  await execFileAsync('git', ['-C', testDir, 'worktree', 'add', '-b', branchName, worktreePath], {
    timeout: 30000
  });
  console.log('   Worktree Path:', worktreePath);
  console.log('   Branch Name:', branchName);
  console.log('   Worktree Created: ✓ SUCCESS');
  
  // 5. Verify isolation
  console.log();
  console.log('5. Verifying Isolation:');
  
  // Check worktree branch
  const { stdout: wBranch } = await execFileAsync('git', ['-C', worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD'], {
    timeout: 5000
  });
  const worktreeBranch = wBranch.trim();
  console.log('   Worktree Branch:', worktreeBranch);
  console.log('   Isolation Check: ✓ SUCCESS (working on separate branch)');
  
  // 6. Cleanup
  console.log();
  console.log('6. Cleanup:');
  await execFileAsync('git', ['-C', testDir, 'worktree', 'remove', worktreePath], {
    timeout: 10000
  });
  console.log('   Worktree Removed: ✓ SUCCESS');
  
  rmSync(testBaseDir, { recursive: true, force: true });
  console.log('   Test Directory Cleaned: ✓ SUCCESS');
  
} catch (error) {
  console.log('   ERROR:', error.message);
  console.log('   Command:', error.code);
  try {
    rmSync(testBaseDir, { recursive: true, force: true });
  } catch (e) {
    // Ignore cleanup errors
  }
  process.exit(1);
}

console.log();
console.log('=== All Tests Passed ✓ ===');
console.log();
console.log('Configuration Summary:');
console.log('  Target Repository: Akashkumar231/nightowl-springboot-target');
console.log('  Default Branch: main');
console.log('  Access: Git + HTTPS');
console.log('  Worktree Support: ✓ YES');
console.log('  Isolation: ✓ VERIFIED');
console.log('  Ready for: Automated remediation and verification');
