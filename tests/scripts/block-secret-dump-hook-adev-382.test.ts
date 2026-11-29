/**
 * ADEV-382: the secret-dump hook is in the repo, so every machine and harness gets it, not only
 * Jon's MacBook. It must block what the MacBook's Python hook blocked, plus Read/Edit/Grep of
 * env and key files, and it must not block ordinary work.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blockReason } from '@/.claude/hooks/block-secret-dump.mjs'
import { mergeHousekeeping } from '@/scripts/bootstrap-merge-local-settings.mjs'

const ENV = ['.', 'env'].join('')

describe('block-secret-dump hook (ADEV-382)', () => {
  it.each([
    ['Read', { file_path: `/repo/${ENV}.local` }],
    ['Read', { file_path: `/repo/${ENV}` }],
    ['Read', { file_path: '/repo/developer_cert.p12' }],
    ['Read', { file_path: '/Users/x/Downloads/app.private-key.pem' }],
    ['Edit', { file_path: `/repo/${ENV}.production` }],
    ['Grep', { pattern: 'URL', path: `/repo/${ENV}.local`, output_mode: 'content' }],
    ['Bash', { command: `cat ${ENV}.local` }],
    ['Bash', { command: `grep DATABASE_URL ${ENV}.local` }],
    ['Bash', { command: `node -e "x" ${ENV}` }],
    ['Bash', { command: 'printenv' }],
    ['Bash', { command: 'env | sort' }],
    ['Bash', { command: 'echo $VERCEL_TOKEN' }],
  ])('blocks %s %j', (tool, input) => {
    expect(blockReason(tool, input)).toBeTruthy()
  })

  it.each([
    ['Read', { file_path: '/repo/app/page.tsx' }],
    ['Read', { file_path: `/repo/${ENV}.example` }],
    ['Grep', { pattern: 'URL', path: `/repo/${ENV}.local`, output_mode: 'count' }],
    ['Grep', { pattern: 'x', glob: '*.ts', output_mode: 'content' }],
    ['Bash', { command: `grep -c '^DATABASE_URL=' ${ENV}.local` }],
    ['Bash', { command: `grep -q '^DATABASE_URL=.' ${ENV}.local && echo set` }],
    ['Bash', { command: `ln -s ../astrid-web/${ENV}.local ${ENV}.local` }],
    ['Bash', { command: 'npm run predeploy' }],
    ['Bash', { command: 'ls -la' }],
    ['Bash', { command: 'echo done' }],
    ['WebFetch', { url: 'https://example.com' }],
  ])('allows %s %j', (tool, input) => {
    expect(blockReason(tool, input)).toBeNull()
  })

  it('exits 2 with the reason when run as the hook, and 0 on unreadable input', () => {
    const run = (stdin: string) =>
      spawnSync(process.execPath, ['.claude/hooks/block-secret-dump.mjs'], { input: stdin, encoding: 'utf8' })
    const blocked = run(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: `/r/${ENV}.local` } }))
    expect(blocked.status).toBe(2)
    expect(blocked.stderr).toMatch(/BLOCKED/)
    expect(run(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: '/r/a.ts' } })).status).toBe(0)
    expect(run('not json').status).toBe(0)
  })

  it('is wired for Bash, Read, Grep and Edit in the shared settings', () => {
    const settings = JSON.parse(readFileSync('.claude/settings.json', 'utf8'))
    const entry = settings.hooks.PreToolUse.find((h: { matcher: string }) => h.matcher.includes('Read'))
    expect(entry.matcher.split('|').sort()).toEqual(['Bash', 'Edit', 'Grep', 'Read'])
    expect(entry.hooks[0].command).toContain('.claude/hooks/block-secret-dump.mjs')
  })
})

describe('bootstrap merges the auto-mode housekeeping rules (ADEV-382)', () => {
  it('adds the rules once, keeps $defaults first and leaves other keys alone', () => {
    const rules = JSON.parse(readFileSync('.claude/automode-housekeeping.json', 'utf8')).autoMode.allow as string[]
    const local = { permissions: { allow: ['Bash(ls *)'] }, autoMode: { allow: ['my own rule'] } }
    const once = mergeHousekeeping(local, rules)
    expect(once.permissions).toEqual(local.permissions)
    expect(once.autoMode.allow[0]).toBe('$defaults')
    expect(once.autoMode.allow).toContain('my own rule')
    for (const rule of rules) expect(once.autoMode.allow.filter((r: string) => r === rule)).toHaveLength(1)
    expect(mergeHousekeeping(once, rules)).toEqual(once)
  })

  it('the shared settings carry no autoMode, since Claude Code ignores it there', () => {
    expect(JSON.parse(readFileSync('.claude/settings.json', 'utf8')).autoMode).toBeUndefined()
  })

  it('.mcp.json starts the local stdio astrid server, so tool names stay mcp__astrid__*', () => {
    const mcp = JSON.parse(readFileSync('.mcp.json', 'utf8'))
    expect(mcp.mcpServers.astrid).toMatchObject({ type: 'stdio', command: 'node', args: ['mcp/astrid-mcp-launch.js'] })
  })
})
