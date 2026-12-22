import { fetchOpenIssues, fetchQualityGate } from './src/sonar.mjs';

// Sanitize user input for logging to prevent log injection attacks
// Removes control characters that could break log parsing or inject fake entries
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

console.log('=== NightOwl AI - SonarQube Connectivity Verification ===\n');

const sonarToken = process.env.SONAR_TOKEN;
if (!sonarToken) {
  console.log('ERROR: SONAR_TOKEN environment variable not set\n');
  console.log('To configure SonarQube integration:');
  console.log('  1. Get a token from https://sonarcloud.io/account/security/');
  console.log('  2. Set in environment: export SONAR_TOKEN=your_token');
  console.log('  3. Run: npm run verify-sonarqube\n');
  process.exit(1);
}

const config = {
  sonar: {
    url: 'https://sonarcloud.io',
    token: sonarToken,
    projectKey: 'akashkumar231_yadav',
    fixtureFile: undefined
  }
};

console.log('Configuration:');
console.log('  SonarQube URL: https://sonarcloud.io');
console.log('  Project Key: akashkumar231_yadav');
console.log('  Token: (configured)\n');

try {
  console.log('Step 1: Retrieving issues from SonarQube...');
  const issues = await fetchOpenIssues(config.sonar);
  console.log('  Total open issues: ' + issues.length + '\n');
  
  if (issues.length > 0) {
    console.log('Issues by Type:');
    const byType = {};
    for (const issue of issues) {
      byType[issue.type] = (byType[issue.type] || 0) + 1;
    }
    Object.entries(byType).forEach(([type, count]) => {
      console.log('  ' + type + ': ' + count);
    });
    console.log();
    
    console.log('Issues by Severity:');
    const bySeverity = {};
    for (const issue of issues) {
      bySeverity[issue.severity] = (bySeverity[issue.severity] || 0) + 1;
    }
    ['BLOCKER', 'CRITICAL', 'MAJOR', 'MINOR', 'INFO'].forEach(severity => {
      if (bySeverity[severity]) {
        console.log('  ' + severity + ': ' + bySeverity[severity]);
      }
    });
    console.log();
    
    console.log('First 5 issues:');
    for (let i = 0; i < Math.min(5, issues.length); i++) {
      const issue = issues[i];
      console.log((i + 1) + '. [' + sanitizeForLog(issue.severity) + '] ' + sanitizeForLog(issue.key) + ': ' + sanitizeForLog(issue.message));
      console.log('   File: ' + sanitizeForLog(issue.component) + ':' + sanitizeForLog(issue.line));
      console.log('   Type: ' + sanitizeForLog(issue.type) + '\n');
    }
  } else {
    console.log('No open issues found.\n');
  }
  
  console.log('Step 2: Retrieving Quality Gate Status...');
  const gate = await fetchQualityGate(config.sonar);
  console.log('  Quality Gate: ' + sanitizeForLog(gate.status));
  if (gate.failing.length > 0) {
    console.log('  Failing Metrics: ' + sanitizeForLog(gate.failing.join(', ')));
  }
  console.log();
  
  console.log('=== Verification Complete ===\n');
  console.log('Status:');
  console.log('  SonarQube connectivity: OK');
  console.log('  Project accessible: OK');
  console.log('  Issues retrieved: OK (' + issues.length + ' issues)');
  if (issues.length > 0) {
    console.log('  Ready for remediation: YES');
  }
  
} catch (error) {
  console.error();
  console.error('ERROR: ' + sanitizeForLog(error.message));
  if (error.message.includes('401') || error.message.includes('403')) {
    console.log('Authentication failed. Check your SONAR_TOKEN.');
  } else if (error.message.includes('404')) {
    console.log('Project not found. Check SONAR_PROJECT_KEY.');
  } else if (error.message.includes('ENOTFOUND')) {
    console.log('Cannot reach SonarQube. Check network connectivity.');
  }
  process.exit(1);
}
