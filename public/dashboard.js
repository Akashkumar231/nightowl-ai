// Dashboard state
let dashboardState = {
  currentSession: null,
  reports: [],
  sonarqube: null,
  schedule: null
};

/**
 * Fetch and update all dashboard data
 */
async function refreshDashboard() {
  try {
    // Update timestamp
    document.getElementById('lastUpdate').textContent = `Last update: ${new Date().toLocaleTimeString()}`;
    
    // Fetch all data in parallel
    const [sessionData, sonarData, scheduleData, reportsData] = await Promise.all([
      fetch('/api/session/current').then(r => r.json()),
      fetch('/api/sonarqube/status').then(r => r.json()),
      fetch('/api/schedule').then(r => r.json()),
      fetch('/api/reports').then(r => r.json())
    ]);
    
    dashboardState.currentSession = sessionData;
    dashboardState.sonarqube = sonarData;
    dashboardState.schedule = scheduleData;
    dashboardState.reports = reportsData.reports;
    
    // Update UI sections
    updateOverview();
    updateSessionInfo();
    updateSonarQube();
    updateReports();
    updateActivityTimeline();
    updateSystemInfo();
  } catch (error) {
    console.error('Failed to refresh dashboard:', error);
    showError('Failed to fetch dashboard data');
  }
}

/**
 * Update overview section
 */
function updateOverview() {
  const { currentSession } = dashboardState;
  
  // Overall status
  let status = 'Idle';
  if (currentSession?.current) {
    if (currentSession.current.completedAt) status = 'Completed';
    else if (currentSession.current.abandonedAt) status = 'Abandoned';
    else status = 'Running';
  }
  document.getElementById('overallStatus').textContent = status;
  document.getElementById('overallStatus').className = `status-value ${status.toLowerCase()}`;
  
  // Last scan
  if (currentSession?.current?.lastTickAt) {
    const lastScan = new Date(currentSession.current.lastTickAt);
    document.getElementById('lastScan').textContent = formatTime(lastScan);
  }
  
  // Target repository
  fetch('/api/target')
    .then(r => r.json())
    .then(data => {
      const repo = document.getElementById('targetRepo');
      repo.textContent = data.repository === 'unconfigured' ? 'Unconfigured' : data.repository;
      repo.title = data.repository;
    })
    .catch(err => console.error('Failed to fetch target:', err));
}

/**
 * Update session info section
 */
function updateSessionInfo() {
  const { currentSession } = dashboardState;
  const container = document.getElementById('sessionInfo');
  
  if (!currentSession?.current) {
    container.innerHTML = `
      <div class="empty-state">
        <p>No active session</p>
        <button class="btn-primary" onclick="startSession()">Start Session</button>
      </div>
    `;
    return;
  }
  
  const session = currentSession.current;
  const startTime = new Date(session.startedAt);
  const endTime = session.finishedAt ? new Date(session.finishedAt) : new Date();
  const elapsed = endTime - startTime;
  const elapsedPercent = Math.min(100, (elapsed / (6 * 60 * 60 * 1000)) * 100);
  
  container.innerHTML = `
    <div class="session-progress">
      <div class="session-time">
        <div class="time-item">
          <label>Started</label>
          <span class="value">${formatTime(startTime)}</span>
        </div>
        <div class="time-item">
          <label>Elapsed</label>
          <span class="value">${formatDuration(elapsed)}</span>
        </div>
      </div>
      <label>Progress: ${Math.round(elapsedPercent)}%</label>
      <div class="progress-bar">
        <div class="progress-fill" style="width: ${elapsedPercent}%"></div>
      </div>
      <div class="session-time">
        <div class="time-item">
          <label>Ticks</label>
          <span class="value">${session.ticks || 0}</span>
        </div>
        <div class="time-item">
          <label>Status</label>
          <span class="value">${session.completedAt ? 'Completed' : session.abandonedAt ? 'Abandoned' : 'Running'}</span>
        </div>
      </div>
    </div>
  `;
}

/**
 * Update SonarQube section
 */
function updateSonarQube() {
  const { sonarqube } = dashboardState;
  
  if (!sonarqube) return;
  
  document.getElementById('totalIssues').textContent = sonarqube.issues?.total || 0;
  document.getElementById('candidates').textContent = sonarqube.issues?.candidates || 0;
  document.getElementById('organization').textContent = sonarqube.organization || '-';
  
  const qgElement = document.getElementById('qualityGate');
  const status = sonarqube.qualityGate?.status;
  qgElement.textContent = status === 'NONE' ? 'UNKNOWN' : status || 'UNKNOWN';
  qgElement.className = status === 'NONE' ? 'value quality-gate unknown' : 'value quality-gate';
}

/**
 * Update reports section
 */
function updateReports() {
  const { reports } = dashboardState;
  const container = document.getElementById('reportsContainer');
  
  if (!reports || reports.length === 0) {
    container.innerHTML = '<div class="empty-state">No reports available</div>';
    return;
  }
  
  container.innerHTML = reports.slice(0, 5).map(report => {
    const startTime = new Date(report.session?.startedAt);
    const statusClass = report.session?.status || 'unknown';
    
    return `
      <div class="report-item" onclick="viewReport('${report.sessionId}')">
        <div class="report-info">
          <div class="report-title">${report.sessionId}</div>
          <div class="report-meta">${formatTime(startTime)}</div>
        </div>
        <span class="report-status ${statusClass}">${report.session?.status || 'unknown'}</span>
      </div>
    `;
  }).join('');
}

/**
 * Update activity timeline
 */
function updateActivityTimeline() {
  const { reports, currentSession } = dashboardState;
  const container = document.getElementById('activityTimeline');
  
  const activities = [];
  
  // Add current session if running
  if (currentSession?.current && !currentSession.current.completedAt && !currentSession.current.abandonedAt) {
    activities.push({
      icon: '⏳',
      title: `Session ${currentSession.current.sessionId} running`,
      time: currentSession.current.lastTickAt || currentSession.current.startedAt
    });
  }
  
  // Add recent reports
  if (reports && reports.length > 0) {
    reports.slice(0, 3).forEach(report => {
      activities.push({
        icon: '📋',
        title: `Report: ${report.sessionId} - ${report.session?.status}`,
        time: report.session?.finishedAt || report.session?.startedAt
      });
    });
  }
  
  if (activities.length === 0) {
    container.innerHTML = '<div class="empty-state">No recent activity</div>';
    return;
  }
  
  container.innerHTML = activities.map(activity => `
    <div class="activity-item">
      <div class="activity-icon">${activity.icon}</div>
      <div class="activity-content">
        <div class="activity-title">${activity.title}</div>
        <div class="activity-time">${formatTime(new Date(activity.time))}</div>
      </div>
    </div>
  `).join('');
}

/**
 * Update system info section
 */
function updateSystemInfo() {
  // Fetch and display system configuration
  fetch('/api/schedule')
    .then(r => r.json())
    .then(data => {
      if (data.schedule) {
        // Values are in environment, hardcoded defaults for now
        document.getElementById('scanInterval').textContent = '10 minutes';
        document.getElementById('sessionDuration').textContent = '6 hours';
      }
    })
    .catch(err => console.error('Failed to fetch schedule:', err));
}

/**
 * View a specific report
 */
function viewReport(sessionId) {
  fetch(`/api/reports/${sessionId}`)
    .then(r => r.json())
    .then(data => {
      showReportModal(data);
    })
    .catch(err => {
      console.error('Failed to load report:', err);
      showError('Failed to load report');
    });
}

/**
 * Show report modal (simplified - shows as alert for now)
 */
function showReportModal(report) {
  const content = `
Session: ${report.sessionId}
Status: ${report.session?.status}
Duration: ${report.session?.duration}
Issues: ${report.sonarQube?.issues?.total}
Quality Gate: ${report.sonarQube?.qualityGate?.status === 'NONE' ? 'UNKNOWN' : report.sonarQube?.qualityGate?.status}
Handed Off: ${report.remediation?.handedOff?.length || 0}
  `;
  alert(content);
}

/**
 * Start a new session
 */
function startSession() {
  alert('Session start requires CLI command:\nnpm run auto');
}

/**
 * Show error message
 */
function showError(message) {
  console.error(message);
  // Could show toast notification here
}

/**
 * Format time for display
 */
function formatTime(date) {
  return date.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

/**
 * Format duration in human-readable format
 */
function formatDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  
  if (hours > 0) {
    return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
  } else if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s`;
  } else {
    return `${seconds}s`;
  }
}

/**
 * Initialize dashboard on page load
 */
document.addEventListener('DOMContentLoaded', async () => {
  await refreshDashboard();
  
  // Auto-refresh every 10 seconds
  setInterval(() => {
    refreshDashboard().catch(err => console.error('Dashboard refresh error:', err));
  }, 10000);
});
