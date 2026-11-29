# Set up (or re-check) a Windows machine that runs Astrid agents. ADEV-382.
#
#   pwsh ./scripts/bootstrap-agent-machine.ps1
#
# The PC is dev-only: no production credentials, nothing scheduled from this repo (the Windows
# shell's own jobs live in astrid-windows). Idempotent: it never overwrites .env.local or prints a
# secret value, and it ends with a list of what is still missing. macOS and Linux use the .sh twin.
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$Missing = New-Object System.Collections.Generic.List[string]
function Ok($m) { Write-Host "  + $m" }
function Miss($m) { Write-Host "  x $m"; $Missing.Add($m) | Out-Null }
function Has($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

Write-Host "Astrid agent machine bootstrap (role: pc) in $Root"

Write-Host 'Tools'
$wantNode = (Get-Content .nvmrc -ErrorAction SilentlyContinue) -replace '\D', ''
if (Has node) {
  $haveNode = [int](node -p 'process.versions.node.split(".")[0]')
  if ($wantNode -and $haveNode -lt [int]$wantNode) { Miss "node $haveNode is older than .nvmrc ($wantNode)" } else { Ok "node $haveNode" }
} else { Miss "node is not installed (want $wantNode, see .nvmrc)" }
if (Has gh) {
  gh auth status *> $null
  if ($LASTEXITCODE -eq 0) { Ok 'gh is signed in' } else { Miss 'gh is not signed in: gh auth login' }
} else { Miss 'gh is not installed' }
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
foreach ($key in 'DATABASE_URL_DIRECT', 'VERCEL_TOKEN') {
  if (Select-String -Path $localEnv -Pattern "^$key=." -Quiet) { Miss "$key is set, but the PC is dev-only: remove it (docs/AGENT_FLEET.md, secrets by machine role)" }
}

Write-Host 'Claude Code settings'
node -e 'JSON.parse(require("fs").readFileSync(".claude/settings.json","utf8"))' *> $null
if ($LASTEXITCODE -eq 0) { Ok 'shared .claude/settings.json is valid' } else { Miss '.claude/settings.json is missing or not valid JSON' }
$merge = node scripts/bootstrap-merge-local-settings.mjs $Root
if ($LASTEXITCODE -eq 0) { Ok $merge } else { Miss 'could not merge the auto-mode housekeeping rules into .claude/settings.local.json' }

Write-Host 'Scheduled jobs'
Write-Host '  - none from this repo on the PC'

Write-Host ''
if ($Missing.Count -eq 0) { Write-Host 'Ready. Check with: claude -p "/tasks"'; exit 0 }
Write-Host "Still missing ($($Missing.Count)):"
$Missing | ForEach-Object { Write-Host "  - $_" }
exit 1
