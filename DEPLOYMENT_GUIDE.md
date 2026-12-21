# NightOwl AI - Deployment Guide

**Version:** 1.0.0  
**Date:** 2026-12-22  
**Status:** Ready for Production Deployment  

---

## Quick Start

### Option 1: Docker (Recommended)

```bash
# 1. Clone repository
git clone https://github.com/user/nightowl-ai.git
cd nightowl-ai

# 2. Create .env from template
cp .env.example .env

# 3. Configure secrets in .env
nano .env
# Edit:
#   SONAR_URL=https://sonarqube.example.com
#   SONAR_TOKEN=squ_xxxxxxxxxxxx
#   SONAR_PROJECT_KEY=akashkumar231_yadav
#   TARGET_REPOSITORY_URL=https://github.com/owner/repo.git

# 4. Build Docker image
docker build -t nightowl-ai:latest .

# 5. Run container
docker run -d \
  --name nightowl-ai \
  -p 3000:3000 \
  -v nightowl-state:/app/state \
  --env-file .env \
  nightowl-ai:latest

# 6. Verify
curl http://localhost:3000/api/info
# Should return: {\"name\":\"NightOwl AI\",...}

# 7. View dashboard
# Open: http://localhost:3000
```

### Option 2: Docker Compose

```bash
# 1. Clone repository
git clone https://github.com/user/nightowl-ai.git
cd nightowl-ai

# 2. Create .env
cp .env.example .env
nano .env

# 3. Start services
docker-compose up -d

# 4. Verify
docker-compose logs nightowl
docker-compose ps

# 5. View dashboard
# Open: http://localhost:3000

# 6. Stop services
docker-compose down
# (State persists in volume)
```

### Option 3: Node.js Direct (Linux/macOS)

```bash
# 1. Install Node.js 22+
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git

# 2. Clone and setup
sudo mkdir -p /opt/nightowl-ai
cd /opt/nightowl-ai
sudo git clone https://github.com/user/nightowl-ai.git .

# 3. Install dependencies
npm install

# 4. Create .env
sudo cp .env.example .env
sudo nano .env

# 5. Test run
npm run status

# 6. Install as systemd service
sudo cp nightowl-ai.service /etc/systemd/system/
sudo chown root:root /etc/systemd/system/nightowl-ai.service
sudo systemctl daemon-reload

# 7. Create system user
sudo useradd -r -s /bin/bash -d /opt/nightowl-ai nightowl
sudo chown -R nightowl:nightowl /opt/nightowl-ai

# 8. Start service
sudo systemctl enable nightowl-ai
sudo systemctl start nightowl-ai

# 9. Check status
sudo systemctl status nightowl-ai
sudo journalctl -u nightowl-ai -f
```

---

## Configuration

### Required Environment Variables

```bash
# SonarQube - Required
SONAR_URL=https://sonarqube.example.com
SONAR_TOKEN=squ_xxxxxxxxxxxxxxxxxxxxxxxxxxxx
SONAR_PROJECT_KEY=akashkumar231_yadav

# Target Repository - Required
TARGET_REPOSITORY_URL=https://github.com/Akashkumar231/nightowl-springboot-target.git
```

### Optional Environment Variables

```bash
# Schedule (defaults shown)
SCHEDULE_HOUR_UTC=2                  # Nightly run at 2am UTC
SCAN_INTERVAL_MINUTES=10             # Check every 10 mins
NIGHT_SHIFT_DURATION_HOURS=6         # 6-hour autonomous workflow

# Safety Limits
MAX_HANDOFFS=5                       # Issues per night
MAX_EFFORT_MINUTES=30                # Only "safe" issues
RESUBMIT_AFTER_DAYS=7                # Cooldown period
MAX_ATTEMPTS=3                       # Retry limit

# State Directories
STATE_DIR=state                      # Checkpoints/schedule
RUNS_DIR=runs                        # Execution logs
HANDOFF_DIR=handoffs                 # Issue briefs

# Dashboard
DASHBOARD_PORT=3000                  # HTTP port

# Model (for live LLM analysis - optional)
# OMEGA_LIVE_MODEL=openai:gpt-4
# OPENAI_API_KEY=sk-...
```

### Creating .env File

```bash
# Copy template
cp .env.example .env

# Add secrets
echo 'SONAR_TOKEN=squ_xxxx' >> .env
echo 'TARGET_REPOSITORY_URL=https://github.com/owner/repo.git' >> .env

# Verify (don't print secrets!)
grep -v '^#' .env | grep -v '^$'
```

---

## Docker Deployment Details

### Building the Image

```bash
# Standard build
docker build -t nightowl-ai:latest .

# With build args
docker build \
  --build-arg NODE_VERSION=22 \
  -t nightowl-ai:latest .

# Build specific tag
docker build -t nightowl-ai:1.0.0 .
docker tag nightowl-ai:1.0.0 nightowl-ai:latest
```

### Running the Container

```bash
# Basic run
docker run -d \
  -p 3000:3000 \
  -v nightowl-state:/app/state \
  --env-file .env \
  nightowl-ai:latest

# With resource limits
docker run -d \
  -p 3000:3000 \
  -v nightowl-state:/app/state \
  --memory 2g \
  --cpus 2 \
  --env-file .env \
  nightowl-ai:latest

# With custom name and restart policy
docker run -d \
  --name nightowl-prod \
  --restart unless-stopped \
  -p 3000:3000 \
  -v nightowl-state:/app/state \
  --env-file .env \
  nightowl-ai:latest

# Interactive (for debugging)
docker run -it \
  --rm \
  -v nightowl-state:/app/state \
  --env-file .env \
  nightowl-ai:latest bash
```

### Managing the Container

```bash
# View logs
docker logs nightowl-ai
docker logs -f nightowl-ai  # Follow
docker logs --tail 100 nightowl-ai

# Check health
docker ps | grep nightowl-ai
docker inspect nightowl-ai

# Stop/Start
docker stop nightowl-ai
docker start nightowl-ai

# Restart
docker restart nightowl-ai

# Remove
docker rm -f nightowl-ai

# Execute command inside
docker exec -it nightowl-ai node src/cli.mjs status

# Copy files
docker cp nightowl-ai:/app/state/schedule.json ./
```

### Docker Compose Management

```bash
# Start services
docker-compose up -d
docker-compose up --build  # Rebuild image

# View logs
docker-compose logs
docker-compose logs nightowl -f

# Services status
docker-compose ps
docker-compose stats

# Stop services
docker-compose down
docker-compose down -v  # Remove volumes too

# Run command in container
docker-compose exec nightowl node src/cli.mjs status

# Scale (if applicable)
docker-compose up -d --scale nightowl=2
```

---

## Linux/VM Deployment Details

### Prerequisites

```bash
# Check Node.js version
node --version  # Must be >= 22.18.0

# Check Git
git --version
```

### Installing Node.js (Ubuntu/Debian)

```bash
# Method 1: NodeSource repository (recommended)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs

# Method 2: NVM (node version manager)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh | bash
nvm install 22
nvm use 22
```

### Setup as Systemd Service

```bash
# 1. Create user
sudo useradd -r -s /bin/false nightowl

# 2. Create directory
sudo mkdir -p /opt/nightowl-ai
cd /opt/nightowl-ai

# 3. Clone repository
sudo git clone https://github.com/user/nightowl-ai.git .
sudo chown -R nightowl:nightowl /opt/nightowl-ai

# 4. Install dependencies
sudo -u nightowl npm ci --omit=dev

# 5. Create .env with secrets
sudo cp .env.example .env
sudo chown nightowl:nightowl .env
sudo chmod 600 .env
sudo nano .env

# 6. Install systemd service
sudo cp nightowl-ai.service /etc/systemd/system/
sudo systemctl daemon-reload

# 7. Enable and start
sudo systemctl enable nightowl-ai
sudo systemctl start nightowl-ai

# 8. Check status
sudo systemctl status nightowl-ai
```

### Managing Systemd Service

```bash
# Start/stop/restart
sudo systemctl start nightowl-ai
sudo systemctl stop nightowl-ai
sudo systemctl restart nightowl-ai

# View logs
sudo journalctl -u nightowl-ai
sudo journalctl -u nightowl-ai -f    # Follow
sudo journalctl -u nightowl-ai -n 50 # Last 50 lines

# Enable/disable on boot
sudo systemctl enable nightowl-ai
sudo systemctl disable nightowl-ai

# Check service status
sudo systemctl status nightowl-ai

# Manual trigger of nightly run
sudo -u nightowl node /opt/nightowl-ai/src/cli.mjs run

# Check schedule
sudo -u nightowl node /opt/nightowl-ai/src/cli.mjs status
```

---

## Verifying Deployment

### Health Checks

```bash
# 1. API health check
curl http://localhost:3000/api/info
# Should return JSON with version info

# 2. Schedule status
curl http://localhost:3000/api/schedule
# Should return schedule with next run time

# 3. Session status
curl http://localhost:3000/api/session/current
# Should return current session status

# 4. SonarQube configuration
curl http://localhost:3000/api/sonarqube/status
# Should show configured: true
```

### Dashboard Access

- **URL:** http://localhost:3000 (or http://{hostname}:3000)
- **Features:**
  - Current session status
  - SonarQube integration status
  - Schedule information
  - Recent reports
  - Target repository info

### Logs Inspection

**Docker:**
```bash
docker logs nightowl-ai
# Look for: "🦉 NightOwl AI Dashboard"
# "📊 Running at http://localhost:3000"
```

**Systemd:**
```bash
journalctl -u nightowl-ai -n 20
# Look for startup messages without errors
```

**Files:**
```bash
ls -la state/autonomous/logs/
# Should show recent log files
```

---

## Troubleshooting

### Dashboard Not Accessible

```bash
# 1. Check if container/service is running
docker ps | grep nightowl-ai
# or
sudo systemctl status nightowl-ai

# 2. Check port is exposed
docker port nightowl-ai
# or
sudo netstat -tlnp | grep 3000

# 3. Check for bind errors
docker logs nightowl-ai | grep -i error
# or
journalctl -u nightowl-ai | grep -i error

# 4. Verify firewall
sudo ufw status
sudo ufw allow 3000/tcp
```

### SonarQube Connection Issues

```bash
# 1. Verify credentials in .env
grep SONAR .env

# 2. Test SonarQube connectivity
curl -H "Authorization: Bearer {SONAR_TOKEN}" \
  https://sonarqube.example.com/api/projects/list

# 3. Check logs for auth errors
docker logs nightowl-ai | grep -i sonar
# or
journalctl -u nightowl-ai | grep -i sonar
```

### Git Operations Failing

```bash
# 1. Verify Git is installed
docker exec nightowl-ai git --version
# or (systemd)
git --version

# 2. Check GitHub credentials
# GitHub uses SSH keys or HTTPS tokens
# Verify .git/config has correct remote

# 3. Test Git clone manually
docker exec nightowl-ai \
  git clone https://github.com/owner/repo.git /tmp/test-clone
```

### State Directory Issues

```bash
# 1. Check state volume
docker inspect nightowl-state
# or (systemd)
ls -la /opt/nightowl-ai/state/

# 2. Verify permissions
docker exec nightowl-ai ls -la /app/state/
# Should show rwx for app user

# 3. Check disk space
df -h /app/state
# or
df -h /opt/nightowl-ai/state

# 4. Restore from backup if corrupted
docker cp backup/state/. nightowl-state:/
```

### Container Keeps Restarting

```bash
# 1. View detailed logs
docker logs nightowl-ai --tail 100

# 2. Check resource limits
docker stats nightowl-ai
# If OOMKilled, increase memory limit

# 3. Run interactively to debug
docker run -it --rm \
  --env-file .env \
  -v nightowl-state:/app/state \
  nightowl-ai:latest bash
```

---

## Security Best Practices

### Secrets Management

```bash
# ✅ DO: Use environment variables
export SONAR_TOKEN=squ_xxxx
docker run --env SONAR_TOKEN=$SONAR_TOKEN ...

# ❌ DON'T: Commit .env file
git status | grep .env

# ✅ DO: Use .env.example for reference
cat .env.example

# ✅ DO: Restrict .env file permissions
chmod 600 .env

# ❌ DON'T: Print secrets in logs
# (Application never logs token values)
```

### HTTPS & Reverse Proxy

```bash
# Production should use HTTPS
# Configure reverse proxy (nginx, Caddy, etc.)

# Example nginx configuration
server {
    listen 443 ssl http2;
    server_name nightowl.example.com;
    
    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;
    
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

### Network Security

```bash
# 1. Firewall rules (only allow needed ports)
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp    # SSH
sudo ufw allow 443/tcp   # HTTPS
sudo ufw allow 80/tcp    # HTTP
sudo ufw enable

# 2. Restrict to specific IPs (if applicable)
sudo ufw allow from 192.168.1.0/24 to any port 3000

# 3. Disable unnecessary services
sudo systemctl disable unused-service
```

### Regular Maintenance

```bash
# 1. Keep dependencies updated
npm outdated
npm update

# 2. Update base image
docker pull node:22-alpine
docker build --no-cache -t nightowl-ai:latest .

# 3. Rotate secrets periodically
# Update SONAR_TOKEN, GitHub tokens, etc.

# 4. Monitor logs for suspicious activity
journalctl -u nightowl-ai | grep -i error
```

---

## Upgrade Procedure

### Docker Upgrade

```bash
# 1. Pull latest code
git fetch origin
git checkout main

# 2. Build new image
docker build -t nightowl-ai:latest .

# 3. Stop old container
docker stop nightowl-ai

# 4. Backup state volume
docker cp nightowl-state:/. ./state-backup/

# 5. Create new container
docker run -d \
  --name nightowl-ai \
  -p 3000:3000 \
  -v nightowl-state:/app/state \
  --env-file .env \
  --restart unless-stopped \
  nightowl-ai:latest

# 6. Verify
docker logs nightowl-ai
curl http://localhost:3000/api/info

# 7. Remove old image (optional)
docker rmi nightowl-ai:old-version
```

### Systemd Upgrade

```bash
# 1. Pull latest code
cd /opt/nightowl-ai
sudo git fetch origin
sudo git checkout main

# 2. Update dependencies
sudo -u nightowl npm ci --omit=dev

# 3. Restart service
sudo systemctl restart nightowl-ai

# 4. Verify
sudo journalctl -u nightowl-ai -n 20
```

---

## Disaster Recovery

### Backup Strategy

```bash
# Daily backup of state directory
0 1 * * * docker cp nightowl-state:/. /backups/nightowl-state-$(date +%Y%m%d)/

# Weekly backup of entire config
0 2 * * 0 tar -czf /backups/nightowl-config-$(date +%Y%m%d).tar.gz \
  /opt/nightowl-ai/.env \
  /opt/nightowl-ai/state/
```

### Restore from Backup

```bash
# 1. Stop service
docker stop nightowl-ai
# or
sudo systemctl stop nightowl-ai

# 2. Restore state
docker cp /backups/nightowl-state-20261222/. nightowl-state:/

# 3. Restart service
docker start nightowl-ai
# or
sudo systemctl start nightowl-ai

# 4. Verify
curl http://localhost:3000/api/info
```

---

## Monitoring & Alerting

### Recommended Monitoring Tools

- **Prometheus:** Metrics collection
- **Grafana:** Visualization
- **ELK Stack:** Log aggregation
- **Sentry:** Error tracking
- **PagerDuty:** Incident alerting

### Key Metrics to Monitor

```
- Application availability (uptime)
- Response time (/api/info latency)
- Error rate (5xx responses)
- Autonomous session duration
- State directory disk usage
- Memory usage
- CPU usage
```

---

## Support & Documentation

- **Source Repository:** https://github.com/user/nightowl-ai
- **Issues:** GitHub Issues
- **Documentation:** /docs
- **Configuration:** See `.env.example`

---

**Deployment Guide Version:** 1.0.0  
**Last Updated:** 2026-12-22  
**Status:** Ready for Production  
