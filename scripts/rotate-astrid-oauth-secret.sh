#!/usr/bin/env bash
#
# rotate-astrid-oauth-secret.sh: after rotating the "Fixall scripts and Actions"
# OAuth client secret, push the new value from this Mac's Keychain to every
# GitHub copy (ADEV-643). Run by a person; it never prints the value.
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
TARGETS=(
  "Graceful-Tools/astrid-web:"
  "Graceful-Tools/astrid-web:agent"
  "Graceful-Tools/astrid-web:copilot"
  "Graceful-Tools/astrid-web:copilot-bridge"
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
