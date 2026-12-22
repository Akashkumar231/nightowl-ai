import { spawn } from 'child_process';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir, platform } from 'os';

// Sanitized PATH for child processes (fixed system directories only)
const sanitizedPath = platform() === 'win32'
  ? 'C:\\Windows\\System32;C:\\Windows\\SysWOW64;C:\\Program Files\\Git\\cmd;C:\\Program Files (x86)\\Git\\cmd'
  : '/usr/bin:/bin:/usr/local/bin:/usr/sbin:/sbin';

const spawnEnv = {
  ...process.env,
  PATH: sanitizedPath
};

const tempDir = join(tmpdir(), `git-spawn-test-${Date.now()}`);
mkdirSync(tempDir, { recursive: true });

const testRepo = join(tempDir, 'test-repo');
mkdirSync(testRepo, { recursive: true });

console.log('Creating test repo...');
await new Promise((resolve, reject) => {
  const p = spawn('git', ['init', '--initial-branch=main', testRepo], { env: spawnEnv });
  p.on('close', (code) => {
    if (code === 0) resolve();
    else reject(new Error(`git init failed with code ${code}`));
  });
});

console.log('Cloning with spawn...');
const cloneDir = join(tempDir, 'cloned');
await new Promise((resolve, reject) => {
  const p = spawn('git', ['clone', '--quiet', testRepo, cloneDir], { env: spawnEnv });
  p.stderr.on('data', (data) => console.error('STDERR:', data.toString()));
  p.on('close', (code) => {
    console.log('Clone exit code:', code);
    if (code === 0) resolve();
    else reject(new Error(`git clone failed with code ${code}`));
  });
});

console.log('Success!');
