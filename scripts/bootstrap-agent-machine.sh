#!/usr/bin/env bash
# Set up (or re-check) a machine that runs Astrid agents: macOS or Linux. ADEV-382.
#
#   ./scripts/bootstrap-agent-machine.sh [--role macbook|second-mac|dev]
#
#   macbook     Jon's interactive MacBook. Nothing scheduled. The only machine that may hold
#               production credentials, and only for interactive use.
#   second-mac  The unattended Mac worker: installs cc.astrid.fixall-mac and cc.astrid.user-feedback.
#   dev         (default) Any other dev machine. Nothing scheduled.
#
# Idempotent: run it again any time. It never overwrites .env.local or prints a secret value,
# and it ends with a list of what is still missing. The PC uses bootstrap-agent-machine.ps1.
set -uo pipefail

ROLE=dev
while [ $# -gt 0 ]; do
  case "$1" in
    --role) ROLE="${2:-}"; shift 2 ;;
    --role=*) ROLE="${1#--role=}"; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
case "$ROLE" in macbook|second-mac|dev) ;; *) echo "--role must be macbook, second-mac or dev" >&2; exit 2 ;; esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1
MISSING=()
ok() { printf '  ✓ %s\n' "$1"; }
miss() { printf '  ✗ %s\n' "$1"; MISSING+=("$1"); }

echo "Astrid agent machine bootstrap (role: $ROLE) in $ROOT"

case "$ROOT" in
  "$HOME/Documents"*|"$HOME/Desktop"*|"$HOME/Downloads"*)
    if [ "$ROLE" = second-mac ]; then miss "checkout is in a macOS-protected folder; launchd jobs stall on file-access consent. Clone to ~/src/astrid-web"; fi ;;
esac

echo "Tools"
WANT_NODE="$(tr -dc '0-9' < .nvmrc 2>/dev/null)"
if command -v node >/dev/null 2>&1; then
  HAVE_NODE="$(node -p 'process.versions.node.split(".")[0]')"
  if [ -n "$WANT_NODE" ] && [ "$HAVE_NODE" -lt "$WANT_NODE" ]; then miss "node $HAVE_NODE is older than .nvmrc ($WANT_NODE)"; else ok "node $HAVE_NODE"; fi
else
  miss "node is not installed (want $WANT_NODE, see .nvmrc)"
fi
if command -v gh >/dev/null 2>&1; then
  if [ "$ROLE" = second-mac ]; then ok "gh installed (the loop uses the coder app, not a login)"
  elif gh auth status >/dev/null 2>&1; then ok "gh is signed in"; else miss "gh is not signed in: gh auth login"; fi
else
  miss "gh is not installed"
fi
if command -v claude >/dev/null 2>&1; then ok "claude CLI"; else miss "claude CLI is not installed: npm install -g @anthropic-ai/claude-code, then claude login"; fi
if command -v codex >/dev/null 2>&1; then ok "codex CLI"; else echo "  - codex CLI not installed (optional)"; fi

echo "Dependencies and MCP server"
if [ -d node_modules ]; then ok "node_modules present"; else
  if npm ci >/dev/null 2>&1; then ok "npm ci"; else miss "npm ci failed; run it by hand to see why"; fi
fi
if [ -f dist/mcp/mcp-server-oauth.js ]; then ok "astrid MCP server built"; else
  if npm run -s build:mcp:oauth >/dev/null 2>&1; then ok "built the astrid MCP server"; else miss "npm run build:mcp:oauth failed"; fi
fi

echo "Local environment (dev-only)"
LOCAL_ENV=".env"".local"
if [ -f "$LOCAL_ENV" ]; then
  ok "$LOCAL_ENV exists (left untouched)"
else
  cp ".env"".example" "$LOCAL_ENV" && chmod 600 "$LOCAL_ENV" && ok "wrote a dev-only $LOCAL_ENV from the example; fill in what the steps below name"
fi
for key in ASTRID_OAUTH_CLIENT_ID ASTRID_OAUTH_CLIENT_SECRET; do
  if grep -q "^${key}=." "$LOCAL_ENV" 2>/dev/null; then ok "$key is set"; else miss "$key is empty in $LOCAL_ENV (the MCP server's login; docs/setup/MCP_OAUTH_SETUP.md)"; fi
done
if [ "$ROLE" != macbook ]; then
  for key in DATABASE_URL_DIRECT VERCEL_TOKEN; do
    if grep -q "^${key}=." "$LOCAL_ENV" 2>/dev/null; then miss "$key is set, but a $ROLE machine is dev-only: remove it (docs/AGENT_FLEET.md, secrets by machine role)"; fi
  done
fi

echo "Agent GitHub identity (Astrid Agent Coder app, ADEV-563)"
if [ "$ROLE" = second-mac ] && [ "$(uname)" = Darwin ]; then
  if ! security find-generic-password -s astrid-agent-coder-key >/dev/null 2>&1 && [ -t 0 ]; then
    printf '  Coder app id: '; read -r CODER_ID
    printf '  Coder app private key file (.pem path): '; read -r CODER_PEM
    if [ -n "$CODER_ID" ] && [ -r "$CODER_PEM" ]; then
      security add-generic-password -U -a astrid -s astrid-agent-coder-app-id -w "$CODER_ID" >/dev/null 2>&1
      # One line with literal \n: a multi-line value comes back from the Keychain as hex (ADEV-598).
      CODER_KEY_ONE_LINE="$(awk 'BEGIN{ORS="\\n"}{print}' "$CODER_PEM")"
      security add-generic-password -U -a astrid -s astrid-agent-coder-key -w "$CODER_KEY_ONE_LINE" >/dev/null 2>&1
      echo "  stored in Keychain. Delete the .pem now."
    fi
  fi
  if npx tsx scripts/agent-gh-token.ts --check >/dev/null 2>&1; then ok "minted a coder-app token (loops push as app/astrid-agent-coder)"; else miss "cannot mint a coder-app token: store the key (re-run in a terminal) and install the app on the repos"; fi
  if gh auth status >/dev/null 2>&1; then echo "  - a personal gh login exists; the loop ignores it (own GH_CONFIG_DIR), or run gh auth logout"; fi
else
  echo "  - role $ROLE keeps the person's gh login"
fi

echo "Claude Code settings"
if node -e 'JSON.parse(require("fs").readFileSync(".claude/settings.json","utf8"))' 2>/dev/null; then ok "shared .claude/settings.json is valid"; else miss ".claude/settings.json is missing or not valid JSON"; fi
if node scripts/bootstrap-merge-local-settings.mjs "$ROOT" | sed 's/^/  ✓ /'; then :; else miss "could not merge the auto-mode housekeeping rules into .claude/settings.local.json"; fi

echo "Scheduled jobs"
if [ "$ROLE" = second-mac ]; then
  if [ "$(uname)" != Darwin ]; then
    miss "--role second-mac needs macOS (launchd)"
  elif ./scripts/launchd/install.sh cc.astrid.fixall-mac cc.astrid.user-feedback >/dev/null 2>&1; then
    ok "installed cc.astrid.fixall-mac and cc.astrid.user-feedback (launchctl kickstart gui/\$(id -u)/cc.astrid.fixall-mac to run now)"
  else
    miss "scripts/launchd/install.sh failed; run it by hand to see why"
  fi
else
  echo "  - none for role $ROLE"
fi

echo
if [ ${#MISSING[@]} -eq 0 ]; then
  echo "Ready. Check with: claude -p \"/tasks\""
  exit 0
fi
echo "Still missing (${#MISSING[@]}):"
for item in "${MISSING[@]}"; do echo "  - $item"; done
exit 1
