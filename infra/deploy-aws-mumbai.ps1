<#
.SYNOPSIS
  Provision & bootstrap Engram MCP on AWS Mumbai (ap-south-1) with Tailscale Serve.
.DESCRIPTION
  Creates an AWS Lightsail (2GB RAM, ap-south-1) or EC2 Graviton t4g.small instance,
  installs Docker + Tailscale, locks inbound ports (zero public HTTP/admin ports),
  and configures `tailscale serve --bg http://127.0.0.1:8787`.

  Prerequisites:
    1. Run `aws login` (or configure AWS credentials for ap-south-1)
    2. Have your Supabase Mumbai DATABASE_URL, OPENAI_API_KEY, and Tailscale auth key ready.
#>
param(
  [string]$Region = "ap-south-1",
  [string]$InstanceName = "cortex-mcp-mumbai",
  [string]$AvailabilityZone = "ap-south-1a",
  [string]$BundleId = "small_3_1", # Lightsail ap-south-1: 2 GB RAM, 2 vCPU, 60 GB SSD ($12/mo)
  [string]$BlueprintId = "ubuntu_24_04",
  [string]$TailscaleAuthKey = $env:TAILSCALE_AUTH_KEY,
  [string]$RepoUrl = ""
)

$ErrorActionPreference = "Stop"

Write-Host "==> Checking AWS CLI identity in $Region..." -ForegroundColor Cyan
aws sts get-caller-identity | Out-Host
if ($LASTEXITCODE -ne 0) {
  Write-Error "AWS CLI is not authenticated. Run 'aws login' first, then re-run this script."
  exit 1
}

$UserData = @"
#!/usr/bin/env bash
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl gnupg git ufw

# Install Docker
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker
usermod -aG docker ubuntu

# Install Tailscale
curl -fsSL https://tailscale.com/install.sh | sh
if [ -n "${TailscaleAuthKey}" ]; then
  tailscale up --auth-key="${TailscaleAuthKey}" --hostname="cortex" --ssh
  tailscale serve --bg http://127.0.0.1:8787
fi

# Firewall: deny all public inbound except SSH fallback (optional — can close after Tailscale SSH works)
ufw default deny incoming
ufw default allow outgoing
ufw allow in on tailscale0
ufw --force enable

mkdir -p /opt/cortex-mcp
chown -R ubuntu:ubuntu /opt/cortex-mcp
"@

$UserData = $UserData -replace "`r`n", "`n"

Write-Host "==> Creating Lightsail instance '$InstanceName' in $AvailabilityZone ($BundleId)..." -ForegroundColor Cyan
aws lightsail create-instances `
  --region $Region `
  --instance-names $InstanceName `
  --availability-zone $AvailabilityZone `
  --blueprint-id $BlueprintId `
  --bundle-id $BundleId `
  --user-data $UserData | Out-Host
if ($LASTEXITCODE -ne 0) {
  Write-Error "Failed to create Lightsail instance '$InstanceName'."
  exit 1
}

Write-Host "==> Waiting for instance '$InstanceName' to reach 'running' state..." -ForegroundColor Cyan
for ($i = 0; $i -lt 30; $i++) {
  $state = aws lightsail get-instance-state --region $Region --instance-name $InstanceName --query "state.name" --output text 2>$null
  if ($state -eq "running") { break }
  Start-Sleep -Seconds 5
}

Write-Host "==> Locking Lightsail firewall (removing public HTTP/HTTPS — Tailscale-only access)..." -ForegroundColor Cyan
aws lightsail put-instance-public-ports `
  --region $Region `
  --instance-name $InstanceName `
  --port-infos fromPort=22,toPort=22,protocol=tcp | Out-Host
if ($LASTEXITCODE -ne 0) {
  Write-Warning "Could not update firewall ports yet — re-run put-instance-public-ports once the instance is running."
}

Write-Host @"

==> Provisioning started! Next steps once instance status is 'running':
  1. Verify 'cortex' appears in your Tailscale admin console (https://login.tailscale.com/admin/machines).
  2. Copy this repo + your .env file to /opt/cortex-mcp on the instance (via Tailscale SSH or SCP).
  3. On the instance run:
       cd /opt/cortex-mcp
       docker compose -f infra/docker-compose.prod.yml up -d --build
       sudo tailscale serve --bg http://127.0.0.1:8787
  4. Open your private Engram Dashboard at:
       https://cortex.<your-tailnet>.ts.net/app/
  5. Your MCP endpoint for all 6 agents is:
       https://cortex.<your-tailnet>.ts.net/mcp
"@ -ForegroundColor Green
