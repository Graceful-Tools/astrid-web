# runner-busy.sh — is a GitHub Actions job running on this machine? (ADEV-1144)
# Sourced by scripts/fixall-mac-loop.sh. A job runs as `Runner.Worker`; while one does, the
# unattended loop skips its tick so it never adds load beside iOS CI.
# FIXALL_PS_CMD replaces the process listing (tests).
runner_worker_busy() {
  ${FIXALL_PS_CMD:-ps -axo command} 2>/dev/null | grep -q 'Runner\.Worker'
}
