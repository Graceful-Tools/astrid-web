# claude-sign-in.sh — start `claude` with the year-long sign-in saved on this Mac (ADEV-1766)
# Sourced by scripts/fixall-mac-loop.sh. astrid-ios saves the token from `claude setup-token` with
# `npm run fixall:sign-in`; both loops read that one file.
#
# The value is never printed, never an argument and never exported to the calling script.

# Runs "$@" in place of this shell, so call it in the background: `$!` is then the program itself.
# The token is used only from a plain file that this user owns and nobody else can read (0600).
# Without such a file the program keeps its own sign-in.
exec_with_claude_sign_in() {
  _sign_in_file="$HOME/Library/Application Support/Astrid/claude-sign-in/token"
  if [ -e "$_sign_in_file" ] || [ -L "$_sign_in_file" ]; then
    # GNU stat first: BSD stat refuses -c, while GNU stat reads -f as something else.
    _sign_in_mode="$(stat -c '%a' "$_sign_in_file" 2>/dev/null || stat -f '%Lp' "$_sign_in_file" 2>/dev/null)"
    if [ -L "$_sign_in_file" ] || [ ! -f "$_sign_in_file" ] || [ ! -O "$_sign_in_file" ] || [ "$_sign_in_mode" != 600 ]; then
      echo "  ⚠️  the saved Claude sign-in is not a file only you can read (owner you, mode 0600), so it is not used"
    else
      _sign_in_token="$(tr -d '[:space:]' < "$_sign_in_file")"
      if [ -n "$_sign_in_token" ]; then
        echo "  claude uses the saved year-long sign-in"
        export CLAUDE_CODE_OAUTH_TOKEN="$_sign_in_token"
      else
        echo "  ⚠️  the saved Claude sign-in is empty, so it is not used"
      fi
    fi
  fi
  exec "$@"
}
