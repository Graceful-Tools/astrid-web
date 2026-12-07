#!/usr/bin/env bash
#
# rotate-astrid-oauth-secret.sh: after rotating the "Fixall scripts and Actions"
# OAuth client secret, push the new value from this Mac's Keychain to the GitHub
# copies that use this client (ADEV-643, ADEV-654). Run by a person; it never prints the value.
#
#   1. Settings → Agents & connections → the app's row → Rotate, keep the old
#      secret for 24 hours, copy the new one.
#   2. security add-generic-password -U -a "$USER" -s astrid-oauth-client-secret -w
#      (paste at the prompt, twice)
#   3. scripts/rotate-astrid-oauth-secret.sh
#
# Local scripts and the MCP server read the Keychain item when the secret's line
# is absent from .env.local, so step 2 also updates this Mac. A machine on a
# different OAuth client needs nothing.

set -euo pipefail

SERVICE=astrid-oauth-client-secret
NAME=ASTRID_OAUTH_CLIENT_SECRET
# repo:environment ("repo:" alone is the repository secret).
#
# Only the places whose ASTRID_OAUTH_CLIENT_ID is THIS client ("Fixall scripts and Actions").
# An environment secret overrides the repo one, so an environment counts only if its own
# client id is Fixall's. Since 2026-12-07 the astrid-web `agent` environment uses the Fixall
# client (ADEV-654). The `copilot` and `copilot-bridge` environments use the
# "GitHub Actions · copilot@astrid.cc" app: pushing this secret there pairs it with the wrong
# client, and their runs fail the token request with HTTP 401 (that took the cloud fleet down
# on 2026-12-06). Rotate that app separately, into those two environments.
# If you point an environment at another client, update this list in the same change.
TARGETS=(
  "Graceful-Tools/astrid-web:"
  "Graceful-Tools/astrid-web:agent"
  "Graceful-Tools/astrid-ios:"
)

if ! value="$(security find-generic-password -s "$SERVICE" -w 2>/dev/null)" || [ -z "$value" ]; then
  echo "No Keychain item '$SERVICE'. Run step 2 first." >&2
  exit 1
fi

for target in "${TARGETS[@]}"; do
  repo="${target%%:*}"
  env="${target#*:}"
  if [ -n "$env" ]; then
    printf %s "$value" | gh secret set "$NAME" -R "$repo" --env "$env"
  else
    printf %s "$value" | gh secret set "$NAME" -R "$repo"
  fi
done
unset value

echo "Updated ${#TARGETS[@]} GitHub copies. Check: gh secret list -R Graceful-Tools/astrid-web"

# ADEV-654: prove the cloud agent still gets a token, so a rotation cannot half-apply
# unnoticed. A dry_run agent-run stops after preflight; a 401 there is the failure to catch.
REPO=Graceful-Tools/astrid-web
echo "Dispatching a dry_run agent-run to check preflight..."
gh workflow run agent-run.yml -R "$REPO" -f dry_run=true
sleep 15
run_id="$(gh run list -R "$REPO" --workflow agent-run.yml --event workflow_dispatch --limit 1 --json databaseId --jq '.[0].databaseId')"
if ! gh run watch "$run_id" -R "$REPO" --exit-status >/dev/null; then
  if gh run view "$run_id" -R "$REPO" --log 2>/dev/null | grep -q 'HTTP 401'; then
    echo "FAILED: preflight got HTTP 401. An environment (agent, copilot, copilot-bridge) pairs its own client id with the wrong secret. Run $run_id." >&2
  else
    echo "FAILED: the dry_run agent-run did not pass. Run $run_id." >&2
  fi
  exit 1
fi
echo "Preflight passed (run $run_id)."
