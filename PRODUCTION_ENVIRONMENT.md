# NightOwl AI - Production Environment Configuration

**Date:** 2026-12-22  
**Purpose:** Production deployment checklist and configuration requirements  
**Status:** Ready for Deployment  

---

## 1. Prerequisites

### System Requirements

**Minimum:**
- CPU: 1 core (2 cores recommended)
- RAM: 1 GB (2 GB recommended)
- Disk: 10 GB (SSD recommended)
- Network: 100 Mbps

**Recommended (Production):**
- CPU: 2 cores
- RAM: 2 GB
- Disk: 20 GB SSD
- Network: 1 Gbps
- Uptime: 99.5% SLA

### Software Requirements

- **Node.js:** 22.18.0 or later
- **Git:** Latest stable
- **Docker:** 20.0+ (if using Docker deployment)
- **Docker Compose:** 1.29+ (if using Docker Compose)
- **Git Credentials:** SSH keys or HTTPS tokens

### Network Requirements

**Outbound:**
- HTTPS to SonarQube server (443)
- HTTPS to github.com (443)
- DNS resolution

**Inbound:**
- HTTP port 3000 (behind reverse proxy for HTTPS in production)

**Firewall Rules:**
```
Inbound:  Allow port 3000 (or 443 for HTTPS after proxy)
Outbound: Allow 443/tcp (SonarQube, GitHub)
Outbound: Allow 53/udp (DNS)
```

---

## 2. External Services Configuration

### SonarQube Setup

**Prerequisites:**
1. SonarQube instance running and accessible
2. Project created in SonarQube
3. User account with "Browse" permission

**Configuration Steps:**

```bash
# 1. Create SonarQube user token
# In SonarQube UI: Administration → Users → Tokens → Generate
# Token format: squ_xxxxxxxxxxxxxxxxxxxxxxxxxxxx
SONAR_TOKEN=squ_xxxxxxxxxxxxxxxxxxxxxxxxxxxx

# 2. Get project key
# In SonarQube UI: Administration → Projects → Copy key
SONAR_PROJECT_KEY=akashkumar231_yadav

# 3. Get SonarQube base URL
SONAR_URL=https://sonarqube.example.com
```

**Verification:**
```bash
# Test SonarQube connectivity
curl -H "Authorization: Bearer ${SONAR_TOKEN}" \
  "${SONAR_URL}/api/projects/list"

# Should return: {\"projects\":[...], \"paging\":{...}}
```

**Token Rotation:**
```bash
# SonarQube tokens should be rotated every 90 days
# In SonarQube UI: Administration → Users → Tokens → Revoke old token
# Generate new token and update deployment configuration
```

### GitHub Setup

**Prerequisites:**
1. GitHub repository account with access to target repository
2. SSH keys or HTTPS token configured

**SSH Key Setup (Recommended):**
```bash
# 1. Generate SSH key (if not already done)
ssh-keygen -t ed25519 -C "nightowl@example.com"
cat ~/.ssh/id_ed25519.pub

# 2. Add to GitHub account
# GitHub Settings → SSH and GPG Keys → New SSH Key

# 3. Add to deployment host
# SSH keys should be in ~/.ssh/ with 600 permissions
chmod 600 ~/.ssh/id_ed25519
chmod 644 ~/.ssh/id_ed25519.pub

# 4. Test connectivity
ssh -T git@github.com
# Should return: Hi {username}! You've successfully authenticated
```

**HTTPS Token Setup (Alternative):**
```bash
# 1. Create personal access token
# GitHub Settings → Developer settings → Personal access tokens → Tokens (classic)
# Required scopes: repo (full control), workflow

# 2. Configure Git credential storage
git config --global credential.helper store

# 3. Test clone
git clone https://{token}@github.com/owner/repo.git
# Git will prompt once, then store credentials
```

**Repository Permissions:**
```bash
# Target repository should have:
# - Main branch protected (read-only)
# - NightOwl should NOT have direct push access
# - Pull request creation allowed
# - Branch creation allowed

# Verify permissions:
git clone https://github.com/Akashkumar231/nightowl-springboot-target.git
# Should succeed
```

---

## 3. Environment Variables

### Required Variables

```bash
# === SONARQUBE CONFIGURATION (REQUIRED) ===
SONAR_URL=https://sonarqube.example.com
SONAR_TOKEN=squ_xxxxxxxxxxxxxxxxxxxxxxxxxxxx
SONAR_PROJECT_KEY=akashkumar231_yadav

# === TARGET REPOSITORY (REQUIRED) ===
TARGET_REPOSITORY_URL=https://github.com/Akashkumar231/nightowl-springboot-target.git
```

### Optional Variables with Defaults

```bash
# === SCHEDULE CONFIGURATION ===
SCHEDULE_HOUR_UTC=2                    # Nightly run at 2am UTC
SCAN_INTERVAL_MINUTES=10               # Check every 10 minutes
NIGHT_SHIFT_DURATION_HOURS=6           # Autonomous workflow duration

# === SAFETY LIMITS ===
MAX_HANDOFFS=5                         # Issues per night
MAX_EFFORT_MINUTES=30                  # Only "safe" issues
RESUBMIT_AFTER_DAYS=7                  # Cooldown period
MAX_ATTEMPTS=3                         # Retry attempts

# === STATE DIRECTORIES ===
STATE_DIR=state                        # Checkpoints/schedule
RUNS_DIR=runs                          # Execution logs
HANDOFF_DIR=handoffs                   # Issue briefs

# === DASHBOARD ===
DASHBOARD_PORT=3000                    # HTTP port
```

### Creating Production .env File

**Security Best Practices:**

```bash
# 1. Use .env.example as template
cp .env.example .env

# 2. Add required secrets ONLY
echo 'SONAR_TOKEN=squ_xxxx' >> .env
echo 'TARGET_REPOSITORY_URL=https://...' >> .env

# 3. Verify no hardcoded secrets in source code
grep -r "squ_" src/  # Should return nothing
grep -r "token" src/ | grep -i "const " # Should return nothing

# 4. Set restrictive permissions
chmod 600 .env

# 5. Verify before deployment
cat .env | grep -v '^#' | grep -v '^$'
# Review for correctness, don't print if it contains secrets
```

### Environment Variable Validation

**On Application Startup:**

The application validates all required variables and exits with helpful error message if missing:

```javascript
function validateConfig(config) {
  const required = {
    'SONAR_URL': 'SonarQube base URL',
    'SONAR_TOKEN': 'SonarQube authentication token',
    'SONAR_PROJECT_KEY': 'SonarQube project key',
    'TARGET_REPOSITORY_URL': 'Target GitHub repository URL'
  };
  
  for (const [key, description] of Object.entries(required)) {
    if (!config[key]) {
      console.error(`FATAL: Missing required configuration: ${key}`);
      console.error(`       Description: ${description}`);
      process.exit(1);
    }
  }
}
```

---

## 4. Deployment Platform Selection

### Docker (Recommended)

**When to Use:**
- ✅ Portable across environments
- ✅ Easy scaling
- ✅ Kubernetes-ready
- ✅ Reproducible builds

**Setup:**
```bash
# Production Docker host requirements:
# - Docker Engine 20.0+
# - 20 GB disk space
# - 2 GB RAM available

# Production registry (store image):
# - Docker Hub
# - GitHub Container Registry (ghcr.io)
# - Private registry
```

### Virtual Machine (Linux)

**When to Use:**
- ✅ Existing Linux infrastructure
- ✅ Direct filesystem access needed
- ✅ Simpler setup
- ❌ Harder to replicate

**Setup:**
```bash
# VM requirements:
# - Ubuntu 22.04 LTS or CentOS 8+
# - 2 CPU cores
# - 2 GB RAM
# - 20 GB disk
# - Root or sudo access
```

### Kubernetes

**When to Use:**
- ✅ Running multiple applications
- ✅ Auto-scaling needed
- ✅ Self-healing required
- ❌ Over-engineered for single app

**Note:** Kubernetes adds complexity. For NightOwl alone, Docker or VM is recommended.

---

## 5. Storage Configuration

### State Directory Storage

**Local Filesystem (Simple):**
```
state/
├── schedule.json              # Next scheduled run
├── handoff-ledger.json        # Handed-over issues
├── autonomous/                # Session checkpoints
└── epochs/                    # Morning reports
```

**Docker Volume (Persistent):**
```bash
# Volume persists across container restarts
docker volume create nightowl-state

# Check volume
docker volume inspect nightowl-state

# Backup volume
docker cp nightowl-state:/. ./state-backup/
```

**Network Filesystem (NFS):**
```bash
# For multi-node deployments
# Mount NFS share
sudo mount -t nfs server:/export /mnt/nightowl-state

# Configure in app
STATE_DIR=/mnt/nightowl-state
```

**S3/Cloud Storage (Future):**
```bash
# Replace file-based storage with cloud
# Requires code changes to openLedger(), scheduleFile(), etc.
# Not recommended for initial deployment
```

### Disk Space Requirements

```
State Directory:
- Initial:    10 MB
- After 1 mo: 50-100 MB (varies by issue count)
- After 1 yr: 500 MB - 1 GB

Recommendation:
- Allocate: 10 GB for state volume
- Monitor: Monthly review
- Cleanup: Archive old logs after 1 year
```

### Backup Strategy

```bash
# Daily automated backup
0 2 * * * docker cp nightowl-state:/. /backups/nightowl-$(date +%Y%m%d)/

# Weekly backup to offsite location
0 3 * * 0 tar -czf /backups/nightowl-$(date +%Y%m%d).tar.gz \
  /backups/nightowl-*/  &&\
  aws s3 cp /backups/nightowl-*.tar.gz s3://backup-bucket/

# Retention: Keep 30 days of daily, 12 weeks of weekly
```

---

## 6. Security Configuration

### Secret Management

**Production Requirement:**
- Never commit `.env` to repository
- Use hosting provider's secret manager
- Rotate secrets every 90 days
- Never print secrets in logs

**Docker Secrets (Swarm):**
```bash
# Create secret
echo 'squ_xxxx' | docker secret create sonar_token -

# Use in service
docker service create \
  --secret sonar_token \
  -e SONAR_TOKEN=/run/secrets/sonar_token \
  nightowl-ai:latest
```

**Kubernetes Secrets:**
```bash
# Create secret
kubectl create secret generic nightowl-secrets \
  --from-literal=sonar_token=squ_xxxx

# Reference in pod
env:
- name: SONAR_TOKEN
  valueFrom:
    secretKeyRef:
      name: nightowl-secrets
      key: sonar_token
```

**Systemd EnvironmentFile:**
```bash
# /opt/nightowl-ai/.env (600 permissions)
# Loaded by systemd service
# Restricted to nightowl user

sudo chmod 600 /opt/nightowl-ai/.env
sudo chown nightowl:nightowl /opt/nightowl-ai/.env
```

### HTTPS Configuration

**Production Requirement:**
- Dashboard must use HTTPS (not HTTP)
- Use valid SSL certificate
- Implement via reverse proxy

**Nginx Reverse Proxy:**
```nginx
server {
    listen 443 ssl http2;
    server_name nightowl.example.com;
    
    ssl_certificate /etc/letsencrypt/live/nightowl.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/nightowl.example.com/privkey.pem;
    ssl_protocols TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    
    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}

# Redirect HTTP to HTTPS
server {
    listen 80;
    server_name nightowl.example.com;
    return 301 https://$server_name$request_uri;
}
```

**Let's Encrypt Certificate (Free):**
```bash
sudo apt-get install certbot python3-certbot-nginx
sudo certbot certonly --nginx -d nightowl.example.com

# Auto-renewal
sudo certbot renew --dry-run  # Test
sudo systemctl enable certbot.timer
```

### Network Security

**Firewall Rules:**
```bash
# Default deny
sudo ufw default deny incoming
sudo ufw default allow outgoing

# Allow SSH
sudo ufw allow 22/tcp

# Allow HTTPS
sudo ufw allow 443/tcp

# Allow HTTP (redirect to HTTPS)
sudo ufw allow 80/tcp

# Optional: Restrict to specific IPs
sudo ufw allow from 10.0.0.0/8 to any port 3000

# Enable
sudo ufw enable
```

**IP Whitelisting (Optional):**
```bash
# If NightOwl should only be accessible from specific IPs
# Configure in firewall/security group

# Example: AWS Security Group
- Inbound: HTTP 80 from 0.0.0.0/0 (let reverse proxy handle HTTPS)
- Inbound: HTTPS 443 from 0.0.0.0/0 (if no reverse proxy)
- Outbound: HTTPS 443 to 0.0.0.0/0 (SonarQube, GitHub)
```

---

## 7. Monitoring & Logging

### Application Logging

**Log Levels:**
- ERROR: Fatal errors, service outages
- WARN: Recoverable issues
- INFO: Normal operation milestones
- DEBUG: Detailed execution flow (not in production)

**Log Output:**
```bash
# To console (captured by Docker/systemd)
docker logs nightowl-ai
journalctl -u nightowl-ai

# To files
state/autonomous/logs/{sessionId}.log
runs/{epochId}/execution.log
```

### Health Monitoring

**Endpoint:** `GET /api/info`

**Check Every 60 Seconds:**
```bash
curl -s http://localhost:3000/api/info | jq .

# Expected Response:
# {
#   "name": "NightOwl AI",
#   "version": "1.0.0",
#   "description": "...",
#   "phase": 6
# }
```

### Performance Monitoring

**Metrics to Collect:**
```
- API Response Time (p50, p95, p99)
- Autonomous Session Duration
- Memory Usage
- Disk Usage (state directory)
- Error Rate
```

**Tool: Prometheus**
```yaml
# prometheus.yml
global:
  scrape_interval: 15s

scrape_configs:
  - job_name: 'nightowl'
    static_configs:
      - targets: ['localhost:9090']  # Custom metrics endpoint
```

---

## 8. Pre-Deployment Checklist

```bash
# Configuration
[ ] .env created with all required variables
[ ] .env NOT committed to git
[ ] SONAR_TOKEN verified (not hardcoded in code)
[ ] TARGET_REPOSITORY_URL accessible
[ ] GitHub SSH keys or HTTPS token configured

# Testing
[ ] All 106 tests passing locally
[ ] Dashboard health check passes
[ ] npm run status returns schedule info
[ ] Docker build succeeds (if using Docker)

# Security
[ ] No hardcoded credentials in source
[ ] .env file has 600 permissions (if VM)
[ ] HTTPS configured (reverse proxy)
[ ] Firewall rules in place
[ ] SSH keys configured (if using SSH for Git)

# Infrastructure
[ ] Storage volume mounted and readable
[ ] Network connectivity verified (SonarQube, GitHub)
[ ] Reverse proxy configured (if needed)
[ ] Backup strategy implemented
[ ] Monitoring configured

# Documentation
[ ] Deployment checklist completed
[ ] Runbook created for common operations
[ ] Team trained on deployment procedure
[ ] Emergency contacts documented
```

---

## 9. Rollback Procedure

### Immediate Rollback (Within 24 Hours)

```bash
# 1. Revert deployment
docker-compose down
docker-compose up -d  # Previous version still exists

# 2. Verify state persists
curl http://localhost:3000/api/session/current

# 3. Check logs for issues
docker-compose logs nightowl
```

### Full Rollback (Using Backup)

```bash
# 1. Stop application
docker-compose down

# 2. Restore previous state
docker cp /backups/nightowl-state-20261221/. nightowl-state:/

# 3. Restart with previous image
docker-compose up -d

# 4. Verify
curl http://localhost:3000/api/info
```

---

## 10. Post-Deployment Verification

```bash
# 1. Health check
curl http://localhost:3000/api/info

# 2. Dashboard accessible
# Open http://localhost:3000 in browser

# 3. Configuration loaded
docker exec nightowl-ai node -e \
  "const c = require('./src/config.mjs').loadConfig(); console.log('SONAR_URL:', c.sonar.url ? '✓ set' : '✗ missing')"

# 4. Next scheduled run
curl http://localhost:3000/api/schedule | jq .schedule.dueAt

# 5. Monitor logs for 1 hour
docker logs -f nightowl-ai

# 6. Verify no errors
docker logs nightowl-ai | grep -i error
```

---

## Support & Escalation

**Issues During Deployment:**
1. Check logs: `docker logs nightowl-ai`
2. Verify environment: `.env` file correctness
3. Test external services: SonarQube, GitHub connectivity
4. Review troubleshooting guide in DEPLOYMENT_GUIDE.md

**Production Incidents:**
1. Check health: `curl /api/info`
2. Review logs: Last 100 lines
3. Restart service: `docker-compose restart`
4. If unresolved: Trigger rollback procedure

---

**Production Environment Version:** 1.0.0  
**Last Updated:** 2026-12-22  
**Status:** Ready for Deployment  
