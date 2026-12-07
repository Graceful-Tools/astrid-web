# Set up (or re-check) a Windows machine that runs Astrid agents. ADEV-382.
#
#   pwsh ./scripts/bootstrap-agent-machine.ps1
#
# The PC is dev-only: no production credentials, nothing scheduled from this repo (the Windows
# shell's own jobs live in astrid-windows). Idempotent: it never overwrites .env.local or prints a
# secret value, and it ends with a list of what is still missing. macOS and Linux use the .sh twin.
#
#   pwsh ./scripts/bootstrap-agent-machine.ps1 -Role windows-worker
#
# windows-worker is the unattended Windows device (d24d236b, the Windows twin of ADEV-390). It runs
# astrid-windows' scheduled /fixall loop, so it also checks what keeps that loop alive with nobody
# there: a native Node, automatic sign-in after a restart, and the loop's registration.
param([ValidateSet('pc', 'windows-worker')][string]$Role = 'pc')
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$Missing = New-Object System.Collections.Generic.List[string]
function Ok($m) { Write-Host "  + $m" }
function Miss($m) { Write-Host "  x $m"; $Missing.Add($m) | Out-Null }
function Has($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

Write-Host "Astrid agent machine bootstrap (role: $Role) in $Root"

Write-Host 'Tools'
$wantNode = (Get-Content .nvmrc -ErrorAction SilentlyContinue) -replace '\D', ''
if (Has node) {
  # Double quotes outside, single inside: Windows PowerShell 5.1 strips double quotes nested in a
  # native argument, which made this read "node 0" (d24d236b).
  $haveNode = [int](node -p "process.versions.node.split('.')[0]")
  if ($wantNode -and $haveNode -lt [int]$wantNode) { Miss "node $haveNode is older than .nvmrc ($wantNode)" } else { Ok "node $haveNode" }
} else { Miss "node is not installed (want $wantNode, see .nvmrc)" }
if (Has gh) { Ok 'gh installed (the loop uses the coder app, not a login)' } else { Miss 'gh is not installed' }
if (Has claude) { Ok 'claude CLI' } else { Miss 'claude CLI is not installed: npm install -g @anthropic-ai/claude-code, then claude login' }
if (Has codex) { Ok 'codex CLI' } else { Write-Host '  - codex CLI not installed (optional)' }

Write-Host 'Dependencies and MCP server'
if (Test-Path node_modules) { Ok 'node_modules present' } else {
  npm ci *> $null
  if ($LASTEXITCODE -eq 0) { Ok 'npm ci' } else { Miss 'npm ci failed; run it by hand to see why' }
}
if (Test-Path dist/mcp/mcp-server-oauth.js) { Ok 'astrid MCP server built' } else {
  npm run -s build:mcp:oauth *> $null
  if ($LASTEXITCODE -eq 0) { Ok 'built the astrid MCP server' } else { Miss 'npm run build:mcp:oauth failed' }
}

Write-Host 'Local environment (dev-only)'
$localEnv = '.env' + '.local'
if (Test-Path $localEnv) { Ok "$localEnv exists (left untouched)" } else {
  Copy-Item ('.env' + '.example') $localEnv
  Ok "wrote a dev-only $localEnv from the example; fill in what the steps below name"
}
foreach ($key in 'ASTRID_OAUTH_CLIENT_ID', 'ASTRID_OAUTH_CLIENT_SECRET') {
  if (Select-String -Path $localEnv -Pattern "^$key=." -Quiet) { Ok "$key is set" } else { Miss "$key is empty in $localEnv (the MCP server's login; docs/setup/MCP_OAUTH_SETUP.md)" }
}
# Every production key, by name, not just the two this used to check: a dev-only machine that
# still holds DATABASE_URL_PROD read "Ready" (d24d236b). Names only; no value is read.
$prodKey = '^(DATABASE_URL_DIRECT\w*|\w+_PROD(_\w+)?|VERCEL_\w+|NEON_API_KEY|\w*PRIVATE_KEY)='
# A URL whose host (after the authority's '@', else after '//') is local is a dev value, not a
# production key (ADEV-639). 'postgres://localhost:pw@db.example.com' has a remote host and still counts.
$localHostUrl = '^[A-Za-z0-9_]+=["'']?[a-z][a-z0-9+.-]*://([^/@]*@|(?![^/]*@))(localhost|127\.0\.0\.1|\[::1\])([:/?"'']|$)'
Select-String -Path $localEnv -Pattern $prodKey | Where-Object { $_.Line -match '=.' -and $_.Line -notmatch $localHostUrl } | ForEach-Object {
  $key = $_.Line.Split('=')[0]
  Miss "$key is set, but the PC is dev-only: remove it (docs/AGENT_FLEET.md, secrets by machine role)"
}

Write-Host 'Agent GitHub identity (Astrid Agent Coder app, ADEV-563)'
# Asked through CredRead, not by grepping cmdkey: cmdkey prints the target's name in its header even
# when it then says "* NONE *", so that check was always true and this never prompted (ADEV-651).
# Stored by -StoreKey as UTF-8: as UTF-16 (cmdkey) the key exceeds Credential Manager's 2,560 bytes.
if ((pwsh ./scripts/agent-gh-token.ps1 -HasKey) -ne 'yes') {
  $id = Read-Host '  Coder app id'
  $pemPath = Read-Host '  Coder app private key file (.pem path)'
  if ($id -and (Test-Path $pemPath)) {
    pwsh ./scripts/agent-gh-token.ps1 -StoreKey $pemPath -AppId $id
    if ($LASTEXITCODE -eq 0) { Write-Host '  Delete the .pem now.' }
  }
}
pwsh ./scripts/agent-gh-token.ps1 -Check *> $null
if ($LASTEXITCODE -eq 0) { Ok 'minted a coder-app token (loops push as app/astrid-agent-coder)' } else { Miss 'cannot mint a coder-app token: store the key (re-run) and install the app on the repos' }
Write-Host '  - fixall-loop.ps1 (astrid-windows) must set GH_TOKEN from agent-gh-token.ps1 and use its own GH_CONFIG_DIR'

Write-Host 'Claude Code settings'
node -e "JSON.parse(require('fs').readFileSync('.claude/settings.json','utf8'))" *> $null
if ($LASTEXITCODE -eq 0) { Ok 'shared .claude/settings.json is valid' } else { Miss '.claude/settings.json is missing or not valid JSON' }
$merge = node scripts/bootstrap-merge-local-settings.mjs $Root
if ($LASTEXITCODE -eq 0) { Ok $merge } else { Miss 'could not merge the auto-mode housekeeping rules into .claude/settings.local.json' }

Write-Host 'Scheduled jobs'
Write-Host '  - none from this repo on the PC'

if ($Role -eq 'windows-worker') {
  Write-Host 'Unattended Windows worker'
  # The shells here run emulated x64 on an ARM64 machine and report x64, so read the machine's own
  # architecture from the registry, and compare what node itself was built for.
  $machine = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').PROCESSOR_ARCHITECTURE
  if (Has node) {
    $nodeArch = node -p 'process.arch'
    if ($machine -eq 'ARM64' -and $nodeArch -ne 'arm64') { Miss "node is the $nodeArch build on an ARM64 machine; install the ARM64 build so npm and claude run natively" } else { Ok "node is the $nodeArch build" }
  }
  $winlogon = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' -ErrorAction SilentlyContinue
  if ($winlogon.AutoAdminLogon -eq '1') { Ok 'automatic sign-in is on, so the loop survives a restart' } else {
    Miss 'automatic sign-in is off: after a Windows Update restart the loop waits for someone to sign in (Sysinternals Autologon)'
  }
  $windows = Join-Path (Split-Path -Parent $Root) 'astrid-windows'
  $install = Join-Path $windows 'scripts\install-fixall-task.ps1'
  if (Test-Path $install) {
    $status = powershell -NoProfile -ExecutionPolicy Bypass -File $install -Status 2>&1 | Out-String
    if ($status -match 'Matches:\s+yes') { Ok 'the astrid-windows fixall loop is registered and matches its checkout' }
    else { Miss "the astrid-windows fixall loop is not registered, or is stale: powershell -File $install" }
  } else { Miss "no astrid-windows checkout beside this one ($windows); the worker's loop lives there" }
}

Write-Host ''
if ($Missing.Count -eq 0) { Write-Host 'Ready. Check with: claude -p "/tasks"'; exit 0 }
Write-Host "Still missing ($($Missing.Count)):"
$Missing | ForEach-Object { Write-Host "  - $_" }
exit 1
