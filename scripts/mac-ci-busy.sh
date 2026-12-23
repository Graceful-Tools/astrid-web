#!/bin/sh
#
# mac-ci-busy.sh — exit 0 when a GitHub Actions job is running on this machine (ADEV-1144).
#
# The Mac runs iOS CI. An unattended web loop that builds beside a CI job pushed the load to 75
# on 8 cores on 2026-12-23 and simulators timed out booting. fixall-mac-loop.sh calls this before
# it takes any lock and skips its tick when it exits 0. Exit 1 means the machine is free.
#
# FIXALL_CI_PGREP overrides the process lookup (the test uses it).

PGREP="${FIXALL_CI_PGREP:-pgrep}"
if "$PGREP" -f 'Runner\.Worker' >/dev/null 2>&1; then
  echo "a GitHub Actions job (Runner.Worker) is running on this machine"
  exit 0
fi
exit 1
