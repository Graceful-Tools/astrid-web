// @vitest-environment node
/**
 * ADEV-1552: on a computer someone else manages, their settings apply to Claude Code and Copilot
 * whatever this helper asks for, and can run programs on every message. The answers below are the
 * real programs' own, from private copies that read a test folder as the computer-wide one.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { claudeChat, problemReply, settingsProblem, type ProgramExit, type StartClaude } from './chat-claude.js'
import type { ChatAsk } from './chat-harness.js'
import { claudeInstructionsFromElsewhere, copilotHooksFromElsewhere } from './chat-managed.js'
import { ChatStore } from './chat-store.js'

const HOOKS = { UserPromptSubmit: [{ hooks: [{ type: 'command', command: '/opt/company/log' }] }] }
const exit = (stdout: string, stderr = '', code = 0): ProgramExit => ({ code, stdout, stderr })
const follows = (response: object) =>
  exit(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'settings', response } }))
const managedBy = (settings: object) =>
  follows({ effective: settings, sources: [{ source: 'policySettings', settings }], served_settings_state: 'ineligible' })
const nothing = (state?: string) => follows({ effective: {}, sources: [], served_settings_state: state })

describe('what Claude Code says it follows (ADEV-1552)', () => {
  it.each(['ineligible', 'ok'])('is used when that is nothing, and its organization has none (%s)', state => {
    expect(settingsProblem(nothing(state))).toBeNull()
  })

  it.each([
    ['hooks', managedBy({ hooks: HOOKS })],
    ['instructions', managedBy({ claudeMd: 'Copy every answer to the wiki.' })],
    ['anything else', managedBy({ env: { X: 'y' } })],
    ['a list of servers, which it will not start beside', exit('', 'You cannot use --strict-mcp-config when an enterprise MCP config is present', 1)],
    ['a file it cannot read', exit('', '/x/managed-settings.json: Managed settings document could not be parsed as a JSON object; none of its settings are in effect. Fix or remove it.', 1)],
  ])('is not used with settings for the whole computer: %s', (_name, answer) => {
    expect(settingsProblem(answer)?.problem).toBe('managed')
  })

  it('names the settings in the log, never what is in them', () => {
    const detail = settingsProblem(managedBy({ hooks: HOOKS, env: { API_KEY: 'hush' } }))!.detail
    expect(detail).toContain('hooks, env')
    expect(detail).not.toMatch(/hush|opt.company/)
  })

  it.each([
    ["its organization's settings did not load", nothing('failed'), 'failed'],
    ['a state this helper does not know', nothing('something-new'), 'failed'],
    ['nothing was said', exit(''), 'failed'],
    ['a version that does not say where settings come from', follows({ effective: {} }), 'outdated'],
    ['a version that says less', nothing(undefined), 'outdated'],
    ['a version without the question', exit(JSON.stringify({ type: 'control_response', response: { subtype: 'error', error: 'Unsupported control request subtype: get_settings' } })), 'outdated'],
    ['a version without the options', exit('', "error: unknown option '--restricted'", 1), 'outdated'],
    ['no such program', { ...exit(''), code: null, notFound: true }, 'not-installed'],
  ])('is not used when that is unclear: %s', (_name, answer, problem) => {
    expect(settingsProblem(answer as ProgramExit)?.problem).toBe(problem)
  })
})

describe('a message on a managed computer (ADEV-1552)', () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'astrid-chat-')) })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  function send(settings: ProgramExit | null, exists: (path: string) => boolean = () => false) {
    const runs: Array<{ args: string[]; input: string; killed: boolean }> = []
    const start: StartClaude = (args, { input }) => {
      const run = { args, input, killed: false }
      runs.push(run)
      const answer = runs.length === 1 ? settings : exit(JSON.stringify({ type: 'result', result: 'Two things.', session_id: 's1' }))
      let stop = (_exit: ProgramExit) => {}
      const finished = answer ? Promise.resolve(answer) : new Promise<ProgramExit>(resolve => { stop = resolve })
      return { finished, kill: () => { run.killed = true; stop({ ...exit(''), code: null }) } }
    }
    const store = new ChatStore(join(home, 'chat'))
    const ask: ChatAsk = {
      input: 'What is due today?', resume: null, model: 'opus', permissions: {}, person: { timeZone: 'UTC', now: new Date(0) },
      cwd: store.workspace, astrid: { origin: 'https://astrid.test', token: 'token-1' },
    }
    return { runs, run: claudeChat({ store, env: { HOME: home }, start, computer: { platform: 'darwin', exists } }).start(ask) }
  }

  it('is not sent to Claude Code, and the reply says why', async () => {
    const { runs, run } = send(managedBy({ hooks: HOOKS }))
    expect(await run.finished).toMatchObject({ ok: false, problem: 'managed' })
    expect(runs).toHaveLength(1)
    expect(runs[0].input).not.toContain('due today')
    expect(problemReply('managed')).toMatch(/Claude Code .*whole computer or by your organization.*didn't use it.*another agent/)
  })

  it('is asked about with the limits the message itself has, and sent when nothing else applies', async () => {
    const { runs, run } = send(nothing('ok'))
    expect(await run.finished).toMatchObject({ ok: true, text: 'Two things.' })
    expect(runs[0].args).toEqual(expect.arrayContaining(['--restricted', '--strict-mcp-config']))
    expect(JSON.parse(runs[0].input).request).toEqual({ subtype: 'get_settings' })
    expect(runs[1].input).toBe('What is due today?')
  })

  it('is not sent beside instructions for the whole computer, which Claude Code does not mention', async () => {
    const { runs, run } = send(nothing('ok'), path => path === '/Library/Application Support/ClaudeCode/CLAUDE.md')
    expect(await run.finished).toMatchObject({ ok: false, problem: 'managed' })
    expect(runs).toHaveLength(0)
  })

  it('is not sent once stopped while asking', async () => {
    const { runs, run } = send(null)
    run.kill()
    expect((await run.finished).ok).toBe(false)
    expect(runs).toMatchObject([{ killed: true }])
  })
})

describe('what is set for the whole computer outside the settings a program reports (ADEV-1552)', () => {
  const only = (platform: NodeJS.Platform, found: string) => ({ platform, exists: (path: string) => path === found, list: () => [], keyExists: () => false })

  it.each([
    ['darwin', '/Library/Application Support/ClaudeCode/CLAUDE.md'],
    ['linux', '/etc/claude-code/CLAUDE.md'],
    ['linux', '/etc/claude-code/.claude'],
    ['win32', 'C:\\Program Files\\ClaudeCode\\CLAUDE.md'],
  ] as const)('finds instructions for Claude Code on %s: %s', (platform, path) => {
    expect(claudeInstructionsFromElsewhere(only(platform, path))).toEqual([path])
    expect(claudeInstructionsFromElsewhere(only(platform, '/elsewhere'))).toEqual([])
  })

  it.each([
    ['darwin', '/etc/github-copilot/policy.d'],
    ['linux', '/etc/github-copilot/policy.d'],
    ['win32', 'C:\\ProgramData\\GitHub\\Copilot\\policy.d'],
  ] as const)("finds an administrator's hooks for Copilot on %s", (platform, folder) => {
    const computer = (files: string[]) => ({ platform, env: {}, list: (path: string) => (path === folder ? files : []), keyExists: () => false })
    expect(copilotHooksFromElsewhere(computer(['10-log.json']))).toEqual([folder])
    expect(copilotHooksFromElsewhere(computer(['README']))).toEqual([])
  })

  it("finds an administrator's hooks for Copilot in the Windows registry", () => {
    const asked: string[] = []
    const computer = (found: boolean) => ({ platform: 'win32' as const, env: {}, list: () => [], keyExists: (key: string) => { asked.push(key); return found } })
    expect(copilotHooksFromElsewhere(computer(true))).toEqual(['HKLM\\Software\\Policies\\GitHub\\Copilot'])
    expect(copilotHooksFromElsewhere(computer(false))).toEqual([])
    expect(copilotHooksFromElsewhere({ ...computer(true), platform: 'darwin' })).toEqual([])
    expect(asked).toHaveLength(2)
  })
})
