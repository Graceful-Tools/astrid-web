#!/usr/bin/env node
/**
 * PreToolUse guard (ADEV-382): refuse tool calls that could print secret VALUES into a transcript.
 *
 * In-repo, Node port of the hook that lived only on Jon's MacBook (~/.claude/hooks/block-secret-dump.py,
 * added 2026-11-01 after a /fixall worker printed a production PGPASSWORD line from .env.local into a
 * session transcript, and it had to be rotated). Node rather than Python so it runs on Windows too.
 *
 * Wired in .claude/settings.json for Bash, Read, Grep and Edit.
 *
 * Blocks:
 *   - Read / Edit / Grep of an env file (.env, .env.local, .env.production, ...) or a key file (*.p12, *.pem, *.key);
 *     Grep is allowed in count or files-only mode, which print no values
 *   - Bash that reads an env file with anything that prints content (cat, head, sed, node, jq, source, ...);
 *     grep is allowed only with -c, -l, -L or -q
 *   - printenv, and a bare `env` / `set` / `export -p` dump
 *   - echoing a secret-looking variable ($..._URL / KEY / SECRET / TOKEN / PASSWORD)
 * Allows: scripts that load env themselves (npx tsx, npm run, dotenvx run), ln -s / cp / ls / test -f on
 * env files, and the committed .env.example / .sample / .template files.
 *
 * Exit 2 = block; stderr goes back to the agent.
 */
import { readFileSync } from 'node:fs'

const ENV_REF = /(?<![\w-])\.env(?:\.(?!example\b|sample\b|template\b)[\w-]+)?(?![\w.-])/
const KEY_FILE = /\.(?:p12|pfx|pem|key)$/i
const READERS =
  'cat|less|more|head|tail|sed|awk|gawk|perl|python3?|ruby|node|bat|strings|xxd|od|hexdump|nl|sort|uniq|cut|tr|diff|paste|column|jq|source|base64|tee|vim?|nano|open'
const READER_RE = new RegExp(`(?:^|[\\s;|&(\`$])(?:${READERS})(?=\\s|$)|(?:^|[;&|]\\s*)\\.\\s+\\S*\\.env`)

/** Why this tool call must not run, or null. Exported for tests. */
export function blockReason(toolName, input = {}) {
  const path = String(input.file_path ?? input.path ?? '')
  const base = path.split(/[\\/]/).pop() ?? ''
  const secretFile = (ENV_REF.test(base) && /^\.env/.test(base)) || KEY_FILE.test(base)

  if (toolName === 'Read' || toolName === 'Edit' || toolName === 'Write' || toolName === 'NotebookEdit') {
    if (secretFile) return `${toolName} on ${base} would put secret values in the transcript.`
    return null
  }
  if (toolName === 'Grep') {
    const glob = String(input.glob ?? '')
    const targetsSecret = secretFile || ENV_REF.test(glob) || KEY_FILE.test(glob)
    const mode = String(input.output_mode ?? 'files_with_matches')
    if (targetsSecret && mode === 'content') return 'Grep in content mode on an env or key file prints values; use count or files_with_matches.'
    return null
  }
  if (toolName !== 'Bash') return null

  const cmd = String(input.command ?? '')
  if (ENV_REF.test(cmd)) {
    if (READER_RE.test(cmd)) return 'this command reads an env file with a tool that prints its contents.'
    for (const m of cmd.matchAll(/(?:^|[\s;|&(])(?:e|f|r|u)?grep\b([^|;&]*)/g)) {
      const args = m[1]
      const flags = [...args.matchAll(/(?:^|\s)-([A-Za-z]+)/g)].map(x => x[1]).join('')
      if (!/[clLq]/.test(flags) && !/--count|--files-with|--quiet/.test(args)) {
        return 'grep on an env file without -c/-l/-q prints matching lines (values).'
      }
    }
  }
  if (/(?:^|[\s;|&(])printenv\b/.test(cmd)) return 'printenv dumps environment values.'
  if (/(?:^|[;&|]\s*)(?:env|set|export\s+-p)\s*(?:$|[|;&>])/.test(cmd)) return 'a bare env/set dump prints every environment value.'
  if (/\b(?:echo|printf)\b[^|;&]*\$\{?[A-Z0-9_]*(?:URL|KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS|CREDENTIALS?)/.test(cmd)) {
    return 'echoing a secret-looking variable prints its value.'
  }
  return null
}

function main() {
  let payload
  try {
    payload = JSON.parse(readFileSync(0, 'utf8') || '{}')
  } catch {
    process.exit(0)
  }
  const why = blockReason(payload.tool_name, payload.tool_input ?? {})
  if (!why) process.exit(0)
  process.stderr.write(
    `BLOCKED by .claude/hooks/block-secret-dump.mjs: ${why}\n` +
      'Never print secret values into the transcript. Check key NAMES only, e.g.\n' +
      "  grep -c '^DATABASE_URL=' .env.local      (is it set? prints a count)\n" +
      "  grep -q '^DATABASE_URL=.' .env.local && echo set\n" +
      '  npx tsx scripts/<script>.ts              (let the script load env itself)\n' +
      'If you need a value, ask Jon instead.\n',
  )
  process.exit(2)
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('block-secret-dump.mjs')) main()
