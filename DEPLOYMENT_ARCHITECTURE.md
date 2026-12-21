# NightOwl AI - Deployment Architecture

**Date:** 2026-12-22  
**Status:** Design Phase  

---

## 1. Application Architecture Overview

### Runtime Components

```
┌─────────────────────────────────────────────────────────────────┐
│                      NightOwl AI Application                     │
├─────────────────────────────────────────────────────────────────┤
│                                                                   │
│  ┌────────────────┐        ┌──────────────────┐                 │
│  │  CLI Interface │        │  Dashboard HTTP  │                 │
│  │  (commands)    │        │  Server (port    │                 │
│  │  - tick        │        │  3000)           │                 │
│  │  - run         │        │                  │                 │
│  │  - auto        │        │  - 7 API         │                 │
│  │  - status      │        │    endpoints     │                 │
│  │  - report      │        │  - Static files  │                 │
│  │  - init        │        │  - JSON reports  │                 │
│  └────────────────┘        └──────────────────┘                 │
│         │                           │                            │
│         └───────────┬───────────────┘                            │
│                     │                                            │
│          ┌──────────▼──────────┐                                 │
│          │  Workflow Engine    │                                 │
│          │  - Autonomous loops │                                 │
│          │  - Recovery/Resume  │                                 │
│          │  - Approval enforce │                                 │
│          └──────────┬──────────┘                                 │
│                     │                                            │
│    ┌────────────────┼────────────────┐                           │
│    │                │                │                           │
│  ┌─▼─────┐   ┌────▼─────┐    ┌─────▼──┐                         │
│  │SonarQube│   │GitHub    │    │Worktree│                         │
│  │Service  │   │Service   │    │Mgmt    │                         │
│  └────────┘   └──────────┘    └────────┘                         │
│       │              │              │                            │
└───────┼──────────────┼──────────────┼────────────────────────────┘
        │              │              │
   ┌────▼──────────────▼──────────────▼──────────┐
   │      External Systems & Storage             │
   ├─────────────────────────────────────────────┤
   │  • SonarQube API                             │
   │  • GitHub (Git clone, PR creation)          │
   │  • Filesystem (state, checkpoints, logs)    │
   └─────────────────────────────────────────────┘
```

### State Storage (File-Based, No Database)

**Location:** `state/` directory (configurable via `STATE_DIR` env var)

**Files:**
- `schedule.json` - Next scheduled execution time
- `handoff-ledger.json` - Track handed-over issues (prevent duplicates)
- `autonomous/` - Session checkpoints for 6-hour autonomous runs
  - `auto-{timestamp}-{random}.json` - Each autonomous session's state
  - `logs/` - Execution logs per session
- `epochs/` - Morning reports per session
  - `{sessionId}/report.json` - Final report
  - `{sessionId}/report.md` - Markdown version

**Key Characteristics:**
- ✅ Atomic JSON writes (no corruption on crash)
- ✅ Persistent across restarts
- ✅ No database required
- ✅ Resume from exact checkpoint on restart
- ✅ Plain text (portable, debuggable)

---

## 2. Deployment Options

### Option A: Docker Container (Recommended)

**Advantages:**
- ✅ Portable across environments
- ✅ Reproducible builds
- ✅ Easy scaling
- ✅ Volume mounts for persistent state
- ✅ Clear separation of concerns
- ✅ Works on any Docker-compatible host

**Components:**
- Base image: `node:22-alpine` (or `node:22-slim`)
- Application code: mounted or baked in
- State directory: Docker volume mount
- Dashboard: Port 3000 (host-mapped)
- Git operations: Included in container

**Deployment:**
```bash
# Build
docker build -t nightowl-ai:latest .

# Run
docker run -d \
  --name nightowl-ai \
  -p 3000:3000 \
  -v nightowl-state:/app/state \
  -e SONAR_URL=https://sonarqube.example.com \
  -e SONAR_TOKEN=your-token \
  -e SONAR_PROJECT_KEY=akashkumar231_yadav \
  -e TARGET_REPOSITORY_URL=https://github.com/owner/repo.git \
  --restart unless-stopped \
  nightowl-ai:latest
```

**Docker Compose:**
```yaml
version: '3.8'
services:
  nightowl:
    image: nightowl-ai:latest
    ports:
      - "3000:3000"
    volumes:
      - nightowl-state:/app/state
    environment:
      - SONAR_URL=https://sonarqube.example.com
      - SONAR_TOKEN=${SONAR_TOKEN}
      - SONAR_PROJECT_KEY=akashkumar231_yadav
      - TARGET_REPOSITORY_URL=${TARGET_REPOSITORY_URL}
      - SCHEDULE_HOUR_UTC=2
      - SCAN_INTERVAL_MINUTES=10
      - NIGHT_SHIFT_DURATION_HOURS=6
    restart: unless-stopped

volumes:
  nightowl-state:
```

### Option B: Node.js Direct on Linux Server

**Advantages:**
- Simpler setup
- No container overhead
- Direct filesystem access

**Setup:**
```bash
# Install Node.js
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs

# Clone and setup
cd /opt/nightowl-ai
git clone https://github.com/user/nightowl-ai .
npm install

# Create .env
sudo cp .env.example .env
sudo nano .env  # Configure secrets

# Run with systemd
sudo cp nightowl-ai.service /etc/systemd/system/
sudo systemctl enable nightowl-ai
sudo systemctl start nightowl-ai
```

**Systemd Service (`nightowl-ai.service`):**
```ini
[Unit]
Description=NightOwl AI - Autonomous Code Remediation
After=network.target

[Service]
Type=simple
User=nightowl
WorkingDirectory=/opt/nightowl-ai
EnvironmentFile=/opt/nightowl-ai/.env
ExecStart=/usr/bin/node src/cli.mjs auto
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

### Option C: Kubernetes Deployment

**Advantages:**
- Auto-scaling
- Self-healing
- Rolling updates
- Production-grade

**Deployment:**
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: nightowl-ai
spec:
  replicas: 1
  selector:
    matchLabels:
      app: nightowl
  template:
    metadata:
      labels:
        app: nightowl
    spec:
      containers:
      - name: nightowl
        image: nightowl-ai:latest
        ports:
        - containerPort: 3000
        env:
        - name: SONAR_URL
          valueFrom:
            configMapKeyRef:
              name: nightowl-config
              key: sonar_url
        - name: SONAR_TOKEN
          valueFrom:
            secretKeyRef:
              name: nightowl-secrets
              key: sonar_token
        volumeMounts:
        - name: state
          mountPath: /app/state
        livenessProbe:
          httpGet:
            path: /api/info
            port: 3000
          initialDelaySeconds: 30
          periodSeconds: 10
        readinessProbe:
          httpGet:
            path: /api/info
            port: 3000
          initialDelaySeconds: 10
          periodSeconds: 5
      volumes:
      - name: state
        persistentVolumeClaim:
          claimName: nightowl-state
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: nightowl-state
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 10Gi
---
apiVersion: v1
kind: Service
metadata:
  name: nightowl-service
spec:
  type: LoadBalancer
  ports:
  - port: 80
    targetPort: 3000
  selector:
    app: nightowl
```

---

## 3. Environment Configuration

### Required Environment Variables

```bash
# SonarQube Integration (REQUIRED)
SONAR_URL=https://sonarqube.example.com
SONAR_TOKEN=squ_xxxxxxxxxxxx
SONAR_PROJECT_KEY=akashkumar231_yadav

# Target Repository (REQUIRED)
TARGET_REPOSITORY_URL=https://github.com/Akashkumar231/nightowl-springboot-target.git

# Schedule (Optional - defaults shown)
SCHEDULE_HOUR_UTC=2                    # Nightly run at 2am UTC
SCAN_INTERVAL_MINUTES=10               # Check every 10 mins during autonomous mode
NIGHT_SHIFT_DURATION_HOURS=6           # Autonomous workflow runs for 6 hours

# Safety Limits (Optional - defaults shown)
MAX_HANDOFFS=5                         # Max issues per night
MAX_EFFORT_MINUTES=30                  # Only "safe" issues
RESUBMIT_AFTER_DAYS=7                  # Cooldown period
MAX_ATTEMPTS=3                         # Retry attempts

# State Directories (Optional - defaults shown)
STATE_DIR=state                        # Checkpoints, schedules
RUNS_DIR=runs                          # Execution logs
HANDOFF_DIR=handoffs                   # Issue briefs

# Dashboard (Optional)
DASHBOARD_PORT=3000                    # HTTP port
```

### Secret Management

**Production Best Practices:**

1. **Never commit `.env`** - Use `.env.example` as template
2. **Store secrets in provider's vault:**
   - Docker: Use secrets (Swarm) or mount from host
   - K8s: Use Secrets resource
   - VM: Use systemd EnvironmentFile with restricted permissions
3. **Validate at startup** - Exit if required vars missing
4. **Never log secret values** - Mask in logs
5. **Rotate tokens regularly** - Set expiration policies

**Validation on Startup:**
```javascript
function validateConfig(config) {
  const required = ['SONAR_URL', 'SONAR_TOKEN', 'SONAR_PROJECT_KEY', 'TARGET_REPOSITORY_URL'];
  for (const key of required) {
    if (!config[key.replace(/_/g, '').toLowerCase()]) {
      console.error(`ERROR: Required configuration missing: ${key}`);
      process.exit(1);
    }
  }
  console.log('✅ Configuration validated');
}
```

---

## 4. Persistent State Storage

### File Structure

```
state/
├── schedule.json              # Next scheduled run
├── handoff-ledger.json        # Handed-over issues (prevent duplicates)
├── autonomous/                # Autonomous session checkpoints
│   ├── auto-20261222-abc123.json
│   ├── auto-20261222-def456.json
│   └── logs/
│       ├── auto-20261222-abc123.log
│       └── auto-20261222-def456.log
└── epochs/                    # Morning reports
    ├── auto-20261222-abc123/
    │   ├── report.json
    │   └── report.md
    └── auto-20261222-def456/
        ├── report.json
        └── report.md
```

### Recovery Mechanism

**On Application Restart:**

1. Load `state/schedule.json` → check if due for nightly run
2. Load `state/autonomous/*.json` → find incomplete sessions
3. If session incomplete:
   - Resume from last checkpoint
   - Verify no duplicate work (fingerprint check)
   - Continue from exact interruption point
4. If session complete or abandoned:
   - Start new session on next scheduled time

**Result:**
- ✅ No data loss on crash
- ✅ No duplicate work
- ✅ Automatic recovery
- ✅ Transparent restart

---

## 5. Network & Security Requirements

### Outbound Connectivity

- **SonarQube API:** HTTPS to SonarQube server
- **GitHub:** HTTPS to github.com (git clone, PR operations)
- **Network policy:** Allow outbound HTTPS only

### Inbound Connectivity

- **Dashboard:** Port 3000 (HTTP) - behind reverse proxy for HTTPS
- **Health checks:** `GET /api/info` → returns JSON

### Security Posture

```
┌──────────────────────────────────────────┐
│          Reverse Proxy / Load Balancer   │
│          (HTTPS termination)              │
└──────────────────┬───────────────────────┘
                   │ HTTP (internal)
        ┌──────────▼──────────┐
        │  NightOwl Container │
        │  Port 3000 (HTTP)   │
        │  - Read-only APIs   │
        │  - No secrets in    │
        │    responses        │
        └─────────┬───────────┘
                  │
        ┌─────────▼──────────┐
        │  Persistent Volume │
        │  /app/state        │
        │  (file-based)      │
        └────────────────────┘
```

**Security Principles:**
- ✅ Secrets in environment (never in code)
- ✅ Read-only dashboard (no write endpoints)
- ✅ Approval before code modification
- ✅ Isolated worktrees (no main branch modification)
- ✅ No automatic pushes to target repo
- ✅ All Git operations within sandbox

---

## 6. Health Checks & Monitoring

### Health Check Endpoint

**Endpoint:** `GET /api/info`

**Response:**
```json
{
  "name": "NightOwl AI",
  "version": "1.0.0",
  "description": "Tech debt night crew autonomous workflow",
  "phase": 6
}
```

**Configuration:**
- Initial delay: 30 seconds (startup time)
- Interval: 10 seconds
- Timeout: 5 seconds
- Failure threshold: 3 consecutive failures

### Monitoring Points

1. **Dashboard Availability:** Check `/api/info` every 10 seconds
2. **Autonomous Session Status:** Check `/api/session/current` for running/completed state
3. **Schedule Status:** Check `/api/schedule` to verify next scheduled run
4. **State Directory:** Monitor disk usage of `state/` volume
5. **Process Logs:** Stream stdout/stderr to logging system

### Alerts

- ❌ Dashboard unreachable for > 5 minutes
- ⚠️ State directory > 90% full
- ⚠️ Autonomous session running > 7 hours (expected max 6)
- ⚠️ No successful night completion in > 7 days

---

## 7. Logging & Observability

### Log Output

**Console Logs:**
- Application startup messages
- Scheduled run execution
- API request summaries (without secrets)
- Error messages with stack traces

**File Logs:**
- `state/autonomous/logs/{sessionId}.log` - Detailed execution log
- Rotation: Keep last 10 sessions (~60 days)

**Configuration:**
```bash
# In production, capture stdout/stderr
docker logs nightowl-ai --tail 100 -f

# Or use a logging driver
docker run \
  --log-driver=splunk \
  --log-opt splunk-token=xyz \
  --log-opt splunk-url=https://splunk.example.com \
  nightowl-ai:latest
```

### Observability

**Metrics to Track:**
- Requests per hour (dashboard usage)
- Autonomous session duration
- Issues processed per night
- Success/failure rate
- Approval rate (% approved vs rejected)

**Traces:**
- Request path through workflow
- Checkpoint save/load operations
- API response times

---

## 8. Graceful Shutdown & Restart

### Shutdown Sequence

1. Stop accepting new workflows
2. Wait for in-flight operations to complete (max 60 seconds)
3. Flush logs and close connections
4. Exit cleanly (exit code 0)

**Implementation:**
```javascript
let shuttingDown = false;

process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down gracefully');
  shuttingDown = true;
  
  // Stop accepting new work
  // Wait for current work to complete (with timeout)
  // Flush and exit
  setTimeout(() => process.exit(1), 60000);
});

// Check shuttingDown flag in main loop
if (shuttingDown) {
  console.log('Waiting for in-flight work to complete...');
  break;  // Exit main loop
}
```

### Restart Recovery

On container/process restart:

1. Load checkpoints from `state/autonomous/`
2. Find incomplete sessions
3. Resume from last checkpoint
4. No duplicate work (fingerprint validation)
5. Continue for remaining duration

**Result:** Transparent restart with automatic recovery

---

## 9. Scaling Considerations

### Single-Instance (Current)

- ✅ Recommended for initial deployment
- ✅ File-based state (no distributed coordination needed)
- ✅ Autonomous workflow runs sequentially
- ✅ Dashboard serves current status

### Multi-Instance (Future)

If scaling is needed:

1. **Shared State Storage:**
   - Replace file-based with shared filesystem (NFS) or S3
   - Implement locking mechanism to prevent concurrent modifications

2. **Distributed Scheduling:**
   - Coordinator elects one instance to run scheduled tasks
   - Other instances stay on standby

3. **Dashboard:**
   - Multiple instances can serve dashboard independently
   - Load balancer routes requests

**Current Recommendation:** Keep single-instance. Complexity of distributed scheduling not justified by autonomous 6-hour workflow.

---

## 10. Deployment Checklist

### Pre-Deployment

- [ ] Environment variables configured (SONAR_TOKEN, SONAR_URL, etc.)
- [ ] `.env` NOT committed to repository
- [ ] `.env.example` updated with all required vars
- [ ] State directory configured (readable/writable)
- [ ] Network access verified (SonarQube, GitHub)
- [ ] All tests passing (106/120, excluding expected Windows sandbox limitation)
- [ ] Dashboard smoke test passes (port 3000 accessible)
- [ ] Persistent volume mounted and tested
- [ ] Git installed in container (for worktree operations)

### Deployment Steps

- [ ] Build Docker image (or deploy to VM)
- [ ] Configure environment variables in production
- [ ] Start application with Docker/systemd
- [ ] Verify health check passes (`GET /api/info`)
- [ ] Check dashboard accessible (http://localhost:3000)
- [ ] Verify state directory created
- [ ] Run initial schedule command (`npm run status`)
- [ ] Configure monitoring/alerts
- [ ] Document deployment specifics

### Post-Deployment

- [ ] Monitor dashboard for 24 hours
- [ ] Verify first scheduled nightly run completes
- [ ] Check morning report generation
- [ ] Verify checkpoint recovery (intentional restart test)
- [ ] Confirm no secrets in logs
- [ ] Collect baseline performance metrics

---

## 11. Recommended Deployment: Docker

**Why Docker?**
- ✅ Reproducible across all environments
- ✅ Portable (dev, staging, production)
- ✅ Easy to scale later
- ✅ Self-contained (no dependency management)
- ✅ Works with Kubernetes (if needed)

**Recommended Hosting:**
- **Development:** Local Docker Desktop
- **Staging:** Single Docker container on small VPS
- **Production:** Docker on dedicated VPS or Kubernetes cluster

**Cost-Effective Options:**
- Linode (5$/mo for single container)
- DigitalOcean (6$/mo for small droplet)
- AWS EC2 (micro tier eligible)
- Self-hosted (if infrastructure available)

---

**Next Phase:** Create Dockerfile and deployment configuration files.

---

**Report Generated:** 2026-12-22  
**Status:** Recommended Deployment Architecture Ready  
