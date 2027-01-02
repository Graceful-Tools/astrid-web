#!/bin/zsh -l
#
# fixall-mac-loop.sh — one scheduled pass of the NARROW unattended Mac duties (ADEV-377).
#
# Runs on the dedicated second Mac (docs/AGENT_FLEET.md → The second Mac). The general web
# loop (fixall-loop.sh) is retired: cloud runs take ordinary Ready work. What cloud runs
# cannot do falls to this loop, and ONLY this:
#
#   1. the landing sweep for held PRs that already carry a passing `agent-security-review`;
#   2. `[mac]` and `needs-mac` tasks;
#   3. `LONG-RUN` tasks;
#   4. answering cloud runs' questions about production facts.
#
# Same lock as every other session (scripts/fixall-session.ts), `claude -p` on the CLI
# subscription (the year-long sign-in astrid-ios `npm run fixall:sign-in` saved, when there is one,
# else the Mac's own: scripts/lib/claude-sign-in.sh), and caffeinate asserted against the run's
# own pid (see fixall-loop.sh for why `-w` and not a wrapper). launchd reaches it through scripts/run-fixall-mac-loop.mjs.
#
# Environment: FIXALL_MODEL (opus), FIXALL_MAX_MINUTES (75), FIXALL_MAX_USD (10; empty = none),
# FIXALL_CAFFEINATE (caffeinate; empty = do not assert), CLAUDE_BIN (~/.local/bin/claude).
#
# The last line is always one RESULT: line.

set -u
export PATH="/opt/homebrew/bin:$PATH"

REPO="${0:A:h:h}"
TSX="$REPO/node_modules/.bin/tsx"
CLAUDE="${CLAUDE_BIN:-$HOME/.local/bin/claude}"
MODEL="${FIXALL_MODEL:-opus}"
MAX_MINUTES="${FIXALL_MAX_MINUTES:-75}"
MAX_USD="${FIXALL_MAX_USD-10}"
export ASTRID_AGENT_MAILBOX=claude

echo "──────── fixall mac loop $(date '+%Y-%m-%d %H:%M:%S') ────────"

cd "$REPO" || { echo "RESULT: FAILED — cannot enter $REPO"; exit 1; }
[ -x "$TSX" ] || { echo "RESULT: FAILED — no tsx at $TSX (run npm ci)"; exit 1; }
[ -x "$CLAUDE" ] || { echo "RESULT: FAILED — no claude CLI at $CLAUDE (set CLAUDE_BIN)"; exit 1; }

# ADEV-1144: this Mac runs iOS CI. Add no load while a GitHub Actions job (Runner.Worker) runs.
. "$REPO/scripts/lib/runner-busy.sh"
if runner_worker_busy; then
  echo "RESULT: SKIPPED — a GitHub Actions job (Runner.Worker) is running on this machine"
  exit 0
fi

# ADEV-563: this unattended loop pushes as the Astrid Agent Coder app, never as a person. It gets
# its own `gh` config directory (so a person's `gh auth` is never read), a 1-hour app token as
# GH_TOKEN, and a git credential helper that mints on demand, so `git push` and `gh pr create`
# both use the app. Personal tokens in the launchd environment are dropped. Without a key the run
# stops: falling back to a person's login is exactly what this prevents.
unset GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
export GH_CONFIG_DIR="${ASTRID_AGENT_GH_CONFIG_DIR:-$HOME/.config/astrid-agent-gh}"
mkdir -p "$GH_CONFIG_DIR" && chmod 700 "$GH_CONFIG_DIR"
GH_TOKEN="$("$TSX" scripts/agent-gh-token.ts)" || { echo "RESULT: FAILED — cannot mint the Astrid Agent Coder token (run scripts/bootstrap-agent-machine.sh --role second-mac)"; exit 1; }
export GH_TOKEN
export GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=""
export GIT_CONFIG_KEY_1=credential.https://github.com.helper
export GIT_CONFIG_VALUE_1="!$TSX $REPO/scripts/agent-gh-token.ts --git-credential"

# One unattended run per machine (ADEV-450), taken before any queue is read.
# Exit 2 is another scheduled run on this host, which is a healthy skip.
"$TSX" scripts/fixall-session.ts acquire --machine --pid $$ --harness claude-code
MACHINE_STATUS=$?
if [ "$MACHINE_STATUS" -eq 2 ]; then
  echo "RESULT: SKIPPED — another unattended run holds this machine"
  exit 0
elif [ "$MACHINE_STATUS" -ne 0 ]; then
  echo "RESULT: FAILED — could not take the machine lock (exit $MACHINE_STATUS)"
  exit 1
fi
HEARTBEAT_PID=""
CLAIMS_FILE=""
# One trap for the whole run: a later `trap` replaces an earlier one, so every release lives here.
cleanup() {
  [ -n "$HEARTBEAT_PID" ] && kill "$HEARTBEAT_PID" 2>/dev/null
  [ -n "$CLAIMS_FILE" ] && rm -f "$CLAIMS_FILE"
  "$TSX" scripts/fixall-session.ts release --pid $$ >/dev/null 2>&1
  "$TSX" scripts/fixall-session.ts release --machine --pid $$ >/dev/null 2>&1
}
trap cleanup EXIT INT TERM

# One session per working tree. Exit 2 is a busy tree, which is a healthy skip.
"$TSX" scripts/fixall-session.ts acquire --pid $$ --harness claude-code --scheduled
LOCK_STATUS=$?
if [ "$LOCK_STATUS" -eq 2 ]; then
  echo "RESULT: SKIPPED — another live session holds this checkout"
  exit 0
elif [ "$LOCK_STATUS" -ne 0 ]; then
  echo "RESULT: FAILED — could not take the working-tree lock (exit $LOCK_STATUS)"
  exit 1
fi

# This script holds the lock; the agent must not try to acquire it again.
export ASTRID_FIXALL_LOCK_HELD=1

PROMPT="/fixall — NARROW MAC RUN. Do only these four things, in this order, and nothing else:
1. The landing sweep (docs/FIXALL_WORKFLOW.md → Doing must not be a dead end): npm run fixall:held, then review and land only PRs that already carry a passing agent-security-review check, through the GitHub ship workflow, whose GitHub-hosted runners run the gates. Do not run npm run predeploy or build:next on this Mac for it. Never use local production credentials.
2. Ready tasks titled [mac] or carrying a NEEDS-MAC: comment that no newer MAC-DONE: or Handoff result: comment has cleared, on the Astrid Web To-do board. If you finish the Mac part but not the task, comment MAC-DONE: <what was done> and return it to Ready so a cloud run can take the rest.
3. Ready tasks flagged LONG-RUN.
4. Cloud runs' handbacks asking for a production fact: answer them on the task.
Take no other Ready task. If none of the four has work, end with RESULT: SKIPPED."

# Claims carry a 15-minute lease (ADEV-449). This sidecar renews them while this script lives, so a
# killed run's task returns to Ready by lease expiry rather than by the idle sweep. Started before
# the session claims anything: it renews only leases taken after it started.
# ADEV-691: claim-fixall-task.ts appends each claim to ASTRID_FIXALL_CLAIMS_FILE, and the sidecar
# renews only those, never a cloud run's fresh claim on the same mailbox.
CLAIMS_FILE=$(mktemp "${TMPDIR:-/tmp}/fixall-mac-claims.XXXXXX")
export ASTRID_FIXALL_CLAIMS_FILE="$CLAIMS_FILE"
"$TSX" scripts/heartbeat-held-claims.ts --agent "$ASTRID_AGENT_MAILBOX" \
  --list a623f322-4c3c-49b5-8a94-d2d9f00c82ba --until-pid $$ --claims-file "$CLAIMS_FILE" &
HEARTBEAT_PID=$!

BUDGET_ARGS=()
[ -n "$MAX_USD" ] && BUDGET_ARGS=(--max-budget-usd "$MAX_USD")

echo "→ narrow /fixall ($MODEL, watchdog ${MAX_MINUTES}m${MAX_USD:+, cap \$$MAX_USD})"
# ADEV-1766: the saved year-long sign-in, for this one process only.
. "$REPO/scripts/lib/claude-sign-in.sh"
exec_with_claude_sign_in "$CLAUDE" -p "$PROMPT" \
  --model "$MODEL" \
  --permission-mode "${FIXALL_PERMISSION_MODE:-acceptEdits}" \
  "${BUDGET_ARGS[@]}" &
CLAUDE_PID=$!

CAFFEINATE_BIN="${FIXALL_CAFFEINATE-caffeinate}"
CAFFEINATE_PID=""
if [ -n "$CAFFEINATE_BIN" ] && command -v "$CAFFEINATE_BIN" >/dev/null 2>&1; then
  "$CAFFEINATE_BIN" -i -m -w "$CLAUDE_PID" &
  CAFFEINATE_PID=$!
elif [ -n "$CAFFEINATE_BIN" ]; then
  echo "  ⚠️  no caffeinate at $CAFFEINATE_BIN — idle sleep may kill this run"
fi

( sleep $((MAX_MINUTES * 60)); kill -TERM "$CLAUDE_PID" 2>/dev/null ) &
WATCHDOG_PID=$!

wait "$CLAUDE_PID"
STATUS=$?
kill "$WATCHDOG_PID" 2>/dev/null
[ -n "$CAFFEINATE_PID" ] && kill "$CAFFEINATE_PID" 2>/dev/null

if [ "$STATUS" -eq 0 ]; then
  echo "RESULT: OK — narrow mac run finished"
else
  echo "RESULT: FAILED — claude exited $STATUS (143 = watchdog)"
  exit 1
fi
