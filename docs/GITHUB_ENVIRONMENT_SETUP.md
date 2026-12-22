# GitHub Environment Setup Guide

## Overview

This guide covers setting up GitHub Environment protection for the NightOwl AI remediation workflow. The GitHub Environment acts as a human approval gate between analysis and execution stages.

**Key Point:** GitHub Environments enforce required reviewer approval at the job level, preventing automated execution without explicit human authorization.

---

## Prerequisites

- Repository owner or admin access to configure environments
- Collaborators or team members who will be reviewers
- GitHub organization (required for teams)

---

## Step 1: Create the Environment

### Navigate to Environment Settings

1. Go to your repository
2. Click **Settings**
3. In the left sidebar, click **Environments**
4. Click **New environment**
5. Name: `nightowl-remediation-approval`
6. Click **Configure environment**

---

## Step 2: Configure Deployment Protection Rules

### Add Required Reviewers

1. Under "Deployment branches and environments", scroll to "Deployment protection rules"
2. Check **Required reviewers**
3. Click **Add reviewers**
4. Select teams or users authorized to approve remediation:
   - Recommended: Create a team (e.g., `code-remediators`)
   - Add individuals who understand the codebase

**Example authorized reviewers:**
- @alice (senior developer)
- @bob (code review lead)
- @remediation-team (GitHub team)

### Restrict to Branches (Optional)

To limit approval workflow to specific branches:

1. Under "Deployment branches and environments"
2. Select "Selected branches"
3. Add branch patterns (e.g., `main`, `develop`)

**Default:** All branches can trigger the workflow (most flexible for testing)

---

## Step 3: Configure Environment Secrets

GitHub Actions requires credentials to connect to SonarQube and the target repository. Store these as environment secrets.

### Add Secrets

1. In the environment settings, scroll to "Secrets and variables"
2. Click **Environment secrets**
3. Add each required secret:

#### Required Secrets

**SONAR_URL**
- Value: `https://sonarcloud.io` (or your SonarQube instance URL)
- Purpose: SonarQube API endpoint for issue analysis

**SONAR_TOKEN**
- Value: Your SonarQube authentication token
- Generate at: `https://sonarcloud.io/account/security/` → "Generate Tokens"
- Scopes needed: `scan`
- **Never share this token; treat as a password**

**SONAR_PROJECT_KEY**
- Value: Your SonarQube project identifier (e.g., `org_project`)
- Find at: SonarCloud project dashboard → Information panel
- Format: `organization_projectname` (e.g., `akashkumar231_yadav`)

**TARGET_REPOSITORY_URL**
- Value: Repository to be remediated (e.g., `https://github.com/user/target-repo.git`)
- Purpose: Cloned during workflow execution for remediation
- Access: Use `https://` with GitHub token or deploy key
- Recommendation: Create a deploy key if accessing a private repository

#### Token for the target repository (pull requests)

**GH_TOKEN** (the `SPRINGPETCLINIC_PAT` or `GH_TOKEN` secret)
- Purpose: lets the execute stage push `fix/sonarqube-*` branches and open pull requests in `GITHUB_REPO`
- Resolution order: `SPRINGPETCLINIC_PAT`, then `GH_TOKEN` secret. There is no token input: dispatch inputs are stored and shown in plain text, so `SONAR_TOKEN` and `GH_TOKEN` are read from secrets only. `GITHUB_TOKEN` is not used, because it cannot write to another repository
- Scope: a fine-grained token limited to the target repository, with Contents and Pull requests set to read and write
- The workflow masks the value in logs and never prints it
- Only needed when `GITHUB_REPO` is set; without it no pull requests are opened

**TIRION_COMMAND** (repository variable `vars.TIRION_COMMAND` or secret) and **TIRION_ARGS** (JSON array, variable or secret)
- Required: the analysis and execute jobs fail with `CONFIG_MISSING` when `TIRION_COMMAND` is not set, so a run can't end green without Tirion having run

#### Optional Secrets

**GITHUB_DEPLOY_KEY** (if targeting private repos)
- Value: SSH private key for repository access
- Generate: `ssh-keygen -t ed25519 -C "nightowl-deploy"`
- Add public key to target repo's Deploy Keys

---

## Step 4: Configure Workflow

The workflow file `.github/workflows/nightowl-remediation.yml` automatically uses this environment. No additional workflow configuration is needed.

### Verify Workflow Uses Environment

The workflow includes:

```yaml
jobs:
  request-approval:
    environment:
      name: nightowl-remediation-approval
```

This ensures that before execution, GitHub will:
1. Wait for required reviewers to approve
2. Block execution if any reviewer rejects
3. Timeout after 30 days (GitHub default)

---

## Step 5: Authorize GitHub Actors

The workflow records approval metadata including `github.actor` (the reviewer's username). Ensure reviewers' GitHub accounts have:

1. **Collaborator access** to the repository (minimum: "maintain" role)
2. **Write permissions** to approve deployments

### Check Reviewer Permissions

1. Go to **Settings** → **Collaborators and teams**
2. Verify each reviewer has "Maintain" or "Admin" role
3. Users with "Triage" or "Pull" roles cannot approve environments

---

## Step 6: Test the Setup

### Manual Workflow Trigger

1. Go to **Actions** tab
2. Select workflow: **NightOwl AI - Code Remediation with Human Approval**
3. Click **Run workflow** → **Run workflow**

### Workflow Execution

**Stage A: Analysis**
- Runs immediately
- Generates proposals
- Status: ✅ Completed or ❌ Failed

**Stage B: Approval Gate**
- Workflow pauses
- GitHub shows "Waiting for reviewer approval"
- Reviewers receive notification (if enabled)

### Approve the Workflow

1. Go to the workflow run
2. Click **Review deployments** (or check email notification)
3. Select reviewers' decision:
   - ✅ **Approve** - Proceeds to Stage C (execution)
   - ❌ **Reject** - Workflow stops, no code changes applied
4. Click **Approve and deploy** or **Reject**

### Stage C: Execution (if approved)

- Remediations execute
- Morning report generated
- Results uploaded as artifacts

---

## Troubleshooting

### "Waiting for reviewer approval" Hangs

**Issue:** Workflow stuck in approval stage

**Solutions:**
1. Check that reviewers received the notification
2. Verify reviewer has "Maintain" or "Admin" role
3. Try approving from GitHub UI directly (Settings → Environments → Review)
4. Timeout is 30 days; workflow will auto-fail after that

### "Review deployments" Button Not Appearing

**Issue:** No approval UI visible

**Solutions:**
1. Verify environment exists and is set to `nightowl-remediation-approval`
2. Ensure at least one required reviewer is configured
3. Check workflow branch matches environment branch restrictions

### Secrets Not Working

**Issue:** `SONAR_TOKEN` or other secrets unavailable in workflow

**Solutions:**
1. Verify secrets are set at **Environment** level, not **Repository** level
2. Check secret names match exactly in workflow:
   - Workflow uses: `${{ secrets.SONAR_TOKEN }}`
   - Secret named: `SONAR_TOKEN` ✅
3. Secrets are case-sensitive

### Approval By Unauthorized User

**Issue:** Someone approved who shouldn't have

**Solutions:**
1. Only users in "Required reviewers" list can approve
2. Update the list to remove unauthorized users
3. Review approval audits at: **Settings** → **Audit log** → Search "deployment"

---

## Best Practices

### 1. Dedicated Reviewer Role

Create a GitHub team for code remediation reviewers:

```bash
# In GitHub organization settings
Teams → New team → "code-remediation-reviewers"
Add members who understand automated fixes
```

### 2. Approval Notifications

Enable email notifications:
1. Go to **Settings** → **Notifications**
2. Check **Deployments** → **On**
3. Reviewers receive email when approval needed

### 3. Audit & Compliance

Track approval decisions:
1. **Settings** → **Audit log**
2. Filter: `deployment`
3. Review who approved what and when

### 4. Secret Rotation

Rotate tokens periodically:
- SonarQube tokens: Regenerate at `sonarcloud.io/account/security/`
- Update environment secret in GitHub
- Revoke old token

### 5. Approval Timeout Management

GitHub auto-fails deployments after 30 days. For long-running analysis:
1. Stage A may take several hours
2. Ensure reviews are completed within 30 days
3. If timeout occurs, manually re-trigger workflow

---

## Security Considerations

### Secret Storage

- **Never** store secrets in code, commits, or artifacts
- Secrets are encrypted by GitHub
- Only accessible during workflow execution
- Reviewers cannot see secrets (by design)

### Approval Integrity

- GitHub cryptographically signs approval decisions
- Cannot be forged or replayed
- Recorded in audit log with reviewer identity
- Workflow output includes approval metadata

### Access Control

- Only "Maintain" or "Admin" collaborators can approve
- Environment-specific secrets limit token scope
- Deploy keys isolate repository access
- GitHub tokens in workflows are temporary (job-scoped)

### Principle of Least Privilege

Recommended configuration:

```yaml
Approvers:        code-remediation-team (3-5 people)
Secrets:          Environment-level (not repository-level)
Deploy Keys:      Single-use SSH key for target repo
Branches:         Restrict to main/develop if possible
Retention:        30 days for artifacts
Audit:            Enabled (default)
```

---

## Approval Workflow Example

### Sequence of Events

```
Scheduled (2am UTC) or Manual Trigger
        ↓
Stage A: Analysis
├─ Analyze issues with SonarQube
├─ Generate proposals
├─ Save checkpoints with fingerprints
└─ Upload as artifacts (1 day retention)
        ↓
Stage B: GitHub Approval Gate
├─ Workflow pauses
├─ GitHub notifies required reviewers
├─ Reviewers check proposals in artifacts
├─ Reviewer approves or rejects
└─ GitHub records decision (actor, timestamp)
        ↓
     [Approved?]
    ↙         ↘
   YES         NO
    ↓          ↓
Stage C    Rejection Handler
├─ Load proposals
├─ Verify fingerprint
├─ Record approval in Omega
├─ Execute remediation
├─ Generate report
└─ Upload results
```

### Sample Approval Email

```
GitHub Deployment Approval Needed

@alice needs to review deployment to environment: nightowl-remediation-approval

Workflow: NightOwl AI - Code Remediation with Human Approval
Run: #42
Branch: main
Triggered by: schedule

Review: https://github.com/owner/repo/deployments/github-environments/nightowl-remediation-approval

Reviewers needed: code-remediation-team
Timeout: 30 days
```

---

## Next Steps

1. **Create the environment** following Step 1-3
2. **Add required reviewers** (Step 2)
3. **Configure secrets** (Step 3)
4. **Test with manual trigger** (Step 6)
5. **Enable schedule** in workflow (optional)
6. **Review first execution** to verify approval flow

---

## Support & Debugging

If the approval workflow isn't working:

1. **Check environment exists:**
   ```
   Settings → Environments → nightowl-remediation-approval ✓
   ```

2. **Verify secrets are set:**
   ```
   Settings → Environments → Secrets and variables ✓
   ```

3. **Check required reviewers:**
   ```
   Settings → Environments → Deployment protection rules ✓
   ```

4. **Review workflow logs:**
   ```
   Actions tab → Select workflow run → View logs
   ```

5. **Audit approval decisions:**
   ```
   Settings → Audit log → Filter: "deployment"
   ```

For issues, check the GitHub status page or contact GitHub Support.
