import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './files.mjs';
import { loadConfig } from './config.mjs';
import { loadMorningReport } from './morning-report.mjs';

const __dirname = join(fileURLToPath(import.meta.url), '..');
const config = loadConfig();
const PUBLIC_DIR = resolve(join(__dirname, '..', 'public'));

const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

/**
 * Validate and normalize a file path to prevent path traversal
 * @param {string} userPath - User-provided path component
 * @param {string} baseDir - Base directory to restrict access to
 * @returns {string|null} - Normalized path if valid, null if traversal attempted
 */
function validateFilePath(userPath, baseDir) {
  // Reject empty or missing paths
  if (!userPath || typeof userPath !== 'string') {
    return null;
  }

  // Reject absolute paths
  if (userPath.startsWith('/') || userPath.startsWith('\\')) {
    return null;
  }

  // Reject Windows drive letters (e.g., C:, D:)
  if (/^[a-zA-Z]:/.test(userPath)) {
    return null;
  }

  // Resolve the requested path relative to base directory
  const requestedPath = resolve(baseDir, userPath);
  const basePath = resolve(baseDir);

  // Verify the resolved path is within the base directory
  // This prevents ../ escapes and symlink attacks
  const relativePath = relative(basePath, requestedPath);
  
  // If relative path starts with .. or is absolute, it's outside base dir
  if (relativePath.startsWith('..') || resolve(relativePath) !== relativePath) {
    return null;
  }

  // Additional check: ensure resolved path starts with base path
  if (!requestedPath.startsWith(basePath)) {
    return null;
  }

  return requestedPath;
}

/**
 * Serve static files with path traversal protection
 */
function serveStatic(filePath, res) {
  try {
    const ext = filePath.substring(filePath.lastIndexOf('.'));
    const mimeType = MIME_TYPES[ext] || 'text/plain';
    const content = readFileSync(filePath);
    
    res.writeHead(200, { 'Content-Type': mimeType });
    res.end(content);
  } catch (error) {
    // Avoid leaking filesystem paths in error messages
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'File not found' }));
  }
}

/**
 * API: Get current session status
 */
function getSessionStatus() {
  try {
    const autonomousDir = join(config.stateDir, 'autonomous');
    if (!existsSync(autonomousDir)) {
      return { status: 'idle', sessions: [] };
    }
    
    const sessionFiles = readdirSync(autonomousDir).filter(f => f.endsWith('.json'));
    if (sessionFiles.length === 0) {
      return { status: 'idle', sessions: [] };
    }
    
    const sessions = sessionFiles
      .map(f => readJson(join(autonomousDir, f)))
      .filter(Boolean)
      .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
    
    const current = sessions[0];
    return {
      status: current.completedAt ? 'completed' : current.abandonedAt ? 'abandoned' : 'running',
      current,
      recentSessions: sessions.slice(0, 5)
    };
  } catch (error) {
    console.error('Error getting session status:', error);
    return { error: 'Internal server error', status: 'error' };
  }
}

/**
 * API: Get SonarQube status
 */
function getSonarQubeStatus() {
  try {
    return {
      configured: !!config.sonar?.token,
      organization: config.sonar?.projectKey?.split('_')[0] || 'unknown',
      projectKey: config.sonar?.projectKey || 'unknown',
      url: config.sonar?.url || 'https://sonarcloud.io',
      issues: {
        total: 0,
        candidates: 0,
        bySeverity: {}
      },
      qualityGate: {
        status: 'NONE',
        conditions: []
      }
    };
  } catch (error) {
    return { error: 'Internal server error' };
  }
}

/**
 * API: Get schedule status
 */
function getSchedule() {
  try {
    const scheduleFile = join(config.stateDir, 'schedule.json');
    const schedule = readJson(scheduleFile);
    
    return {
      configured: !!schedule,
      schedule: schedule || { cadence: 'daily', hourUtc: 2 },
      nextRun: schedule ? new Date(schedule.lastRunAt).getTime() + 86400000 : null
    };
  } catch (error) {
    return { error: 'Internal server error' };
  }
}

/**
 * API: Get available reports
 */
function getReports() {
  try {
    const epochsDir = join(config.stateDir, 'epochs');
    if (!existsSync(epochsDir)) {
      return { reports: [] };
    }
    
    const epochs = readdirSync(epochsDir);
    const reports = epochs
      .map(epoch => {
        try {
          const report = loadMorningReport(join(epochsDir, epoch));
          return report ? { sessionId: epoch, ...report } : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b.session.startedAt) - new Date(a.session.startedAt));
    
    return { reports: reports.slice(0, 10) };
  } catch (error) {
    return { error: 'Internal server error', reports: [] };
  }
}

/**
 * API: Get report details
 */
function getReport(sessionId) {
  try {
    const reportPath = join(config.stateDir, 'epochs', sessionId);
    const report = loadMorningReport(reportPath);
    
    if (!report) {
      return { error: 'Report not found', statusCode: 404 };
    }
    
    return report;
  } catch (error) {
    return { error: 'Internal server error', statusCode: 500 };
  }
}

/**
 * API: Get target repository info
 */
function getTarget() {
  try {
    return {
      repository: config.targetRepository?.url || 'unconfigured',
      branch: 'main (read-only)',
      configured: !!config.targetRepository?.url
    };
  } catch (error) {
    return { error: 'Internal server error' };
  }
}

/**
 * API: Get application info
 */
function getInfo() {
  return {
    name: 'NightOwl AI',
    version: '1.0.0',
    description: 'Tech debt night crew autonomous workflow',
    phase: 6
  };
}

/**
 * HTTP request handler
 */
function handleRequest(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  
  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }
  
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;
  
  // API routes
  if (pathname === '/api/session/current') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getSessionStatus()));
  } else if (pathname === '/api/sonarqube/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getSonarQubeStatus()));
  } else if (pathname === '/api/schedule') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getSchedule()));
  } else if (pathname === '/api/reports') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getReports()));
  } else if (pathname.startsWith('/api/reports/')) {
    const sessionId = pathname.replace('/api/reports/', '');
    // Validate sessionId to prevent path traversal
    if (!sessionId || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid session ID' }));
      return;
    }
    const report = getReport(sessionId);
    const statusCode = report.statusCode || 200;
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(report));
  } else if (pathname === '/api/target') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getTarget()));
  } else if (pathname === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getInfo()));
  } else if (pathname === '/') {
    // Serve index.html
    serveStatic(join(PUBLIC_DIR, 'index.html'), res);
  } else {
    // Serve static files with path traversal protection
    // Normalize pathname by removing leading slash and validating
    const normalizedPath = pathname.startsWith('/') ? pathname.slice(1) : pathname;
    
    // Validate path to prevent traversal
    const filePath = validateFilePath(normalizedPath, PUBLIC_DIR);
    
    if (filePath && existsSync(filePath)) {
      serveStatic(filePath, res);
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    }
  }
}

const PORT = process.env.DASHBOARD_PORT || 3000;
const server = createServer(handleRequest);

server.listen(PORT, () => {
  console.log(``);
  console.log(`🦉 NightOwl AI Dashboard`);
  console.log(`📊 Running at http://localhost:${PORT}`);
  console.log(``);
  console.log(`Open in browser: http://localhost:${PORT}`);
  console.log(`Press Ctrl+C to stop`);
  console.log(``);
});
