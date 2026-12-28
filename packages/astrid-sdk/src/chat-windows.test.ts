// @vitest-environment node
/**
 * ADEV-1308: the Messages helper on Windows. It starts at sign-in with no administrator and no
 * window, finds the `claude` that npm installed without using a shell, and keeps its key to the
 * signed-in user. Windows itself is a stand-in here, except where a test says it is real.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { claudeCommand } from './chat-claude.js'
import { chatLauncherScript, limitToThisUser } from './chat-service-windows.js'
import { ChatStore } from './chat-store.js'
import { runCli } from './cli.js'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'astrid-chat-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

/** Puts a file there, with its folders, and returns its path. */
function put(path: string[], text = '') {
  const file = join(home, ...path)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
  return file
}

describe('finding Claude Code on Windows (ADEV-1308)', () => {
  // As npm writes them: for a program, and for a script that Node runs.
  const forProgram = '@ECHO off\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\claude-code\\bin\\claude.exe"   %*\r\n'
  const forScript = '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n'
    + 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\claude-code\\cli.js" %*\r\n'
  const find = (...dirs: string[]) => claudeCommand({ Path: dirs.join(';') }, 'win32')

  it('starts the program behind claude.cmd, never the .cmd file', () => {
    put(['npm', 'claude.cmd'], forProgram)
    expect(find(join(home, 'npm'))).toBeNull()
    const program = put(['npm', 'node_modules', 'claude-code', 'bin', 'claude.exe'])
    expect(find(join(home, 'empty'), `"${join(home, 'npm')}"`)).toEqual([program])
  })

  it('runs an older, script version with Node', () => {
    put(['npm', 'claude.cmd'], forScript)
    const script = put(['npm', 'node_modules', 'claude-code', 'cli.js'])
    expect(find(join(home, 'npm'))).toEqual([process.execPath, script])
  })

  it('takes the first one on PATH, and nothing from a relative folder', () => {
    const program = put(['bin', 'claude.exe'])
    put(['later', 'claude.exe'])
    expect(find('.', '', join(home, 'bin'), join(home, 'later'))).toEqual([program])
    expect(find('.', '')).toBeNull()
  })

  it('leaves other systems as they were', () => {
    expect(claudeCommand({ PATH: '/bin' }, 'linux')).toEqual(['claude'])
  })
})

describe('the launcher (ADEV-1308)', () => {
  it('runs the helper without a window, and again when it stops, until it is removed', () => {
    const runs: unknown[][] = []
    const env: Record<string, string> = {}
    const logged: string[] = []
    let sleeps = 0
    const script = chatLauncherScript({
      command: ['C:\\Program Files\\nodejs\\node.exe', 'chat', '--folder', 'C:\\100%TEMP%\\Zoë "x"\\'],
      path: 'C:\\Users\\Zoë\\npm',
      log: 'C:\\log.txt',
    })
    // Script Host does not read UTF-8, so nothing outside ASCII may be written.
    expect(script).toMatch(/^[\x0a\x20-\x7e]*$/)

    // `Item(name) = value` is JScript's; the same line here calls set().
    runInNewContext(script.replace(/env\.Item\((.+?)\) = (.+);/g, 'env.set($1, $2);'), {
      ActiveXObject: function (name: string) {
        return name === 'WScript.Shell'
          ? {
              Environment: () => ({ set: (key: string, value: string) => { env[key] = value } }),
              Run: (...args: unknown[]) => { runs.push(args); if (runs.length === 2) throw new Error('missing'); return 1 },
            }
          : {
              GetParentFolderName: () => 'C:\\chat',
              FileExists: () => sleeps < 2,
              OpenTextFile: () => ({ WriteLine: (line: string) => logged.push(line), Close: () => undefined }),
            }
      },
      WScript: { ScriptFullName: 'C:\\chat\\a.js', Arguments: { length: 0 }, Sleep: () => { sleeps++ } },
    })

    expect(runs).toHaveLength(2)
    expect(runs[0]).toEqual([
      '"C:\\Program Files\\nodejs\\node.exe" "chat" "--folder" "C:\\100%ASTRID_PERCENT%TEMP%ASTRID_PERCENT%\\Zoë \\"x\\"\\\\"',
      0, true,
    ])
    expect(env).toEqual({ PATH: 'C:\\Users\\Zoë\\npm', ASTRID_PERCENT: '%', ASTRID_CHAT_LOG: 'C:\\log.txt' })
    expect(logged[0]).toContain('stopped with code 1')
    expect(logged[1]).toContain('could not start: missing')
  })
})

describe('setting it up on Windows (ADEV-1308)', () => {
  /** Windows, as far as these commands can see it. */
  function windows({ icacls = 0, reset = icacls, unkillable = false } = {}) {
    const state = { launchers: [] as string[], runKey: null as string | null, commands: [] as string[][], keySavedBeforePrivate: false }
    const chatDir = join(home, 'Astrid', 'chat')
    const exec = (command: string, args: string[]) => {
      const program = command.split('\\').at(-1)!
      state.commands.push([command, ...args])
      const answer = (stdout = '', code = 0) => ({ code, stdout })
      if (program === 'whoami.exe') return answer('"pc\\zoe","S-1-5-21-1-2-3-1001"\r\n')
      if (program === 'icacls.exe') {
        state.keySavedBeforePrivate ||= existsSync(join(chatDir, 'key.json'))
        return answer('', args.includes('/reset') ? reset : icacls)
      }
      if (program === 'reg.exe') {
        state.runKey = args[0] === 'add' ? args[args.indexOf('/d') + 1] : null
        return answer()
      }
      if (program === 'wscript.exe') { state.launchers.push('4321'); return answer() }
      if (program === 'taskkill.exe') { if (!unkillable) state.launchers = state.launchers.filter(pid => pid !== args[1]); return answer() }
      if (program === 'powershell.exe') return answer(state.launchers.map(pid => `${pid} 1\r\n`).join(''))
      throw new Error(`unexpected ${command}`)
    }
    const npm = put(['npm-bin', 'npm-cli.js'])
    put(['npm-bin', 'npx-cli.js'])
    const lines: string[] = []
    const run = (...argv: string[]) => runCli(['chat', ...argv], {
      env: {
        LOCALAPPDATA: home, SystemRoot: 'C:\\Windows', Path: 'C:\\npm', npm_execpath: npm,
        ASTRID_API_URL: 'https://astrid.test', ASTRID_CLIENT_ID: 'client-1', ASTRID_CLIENT_SECRET: 'hush',
      },
      fetch: (async (input: string | URL | Request) => new Response(JSON.stringify(
        String(input).endsWith('/token') ? { access_token: 't', expires_in: 3600 } : { enabled: true, checkInSeconds: 45, pending: [] },
      ))) as typeof fetch,
      startClaude: () => ({ finished: Promise.resolve({ code: 0, stdout: '3.0.0', stderr: '' }), kill: () => undefined }),
      platform: 'win32',
      exec,
      stdout: line => lines.push(line),
      stderr: line => lines.push(line),
    })
    return { state, lines, run, key: join(chatDir, 'key.json'), launcher: join(chatDir, 'cc.astrid.chat.js') }
  }

  it('starts now and at sign-in for this user only, and can be checked and removed', async () => {
    const pc = windows()
    expect(await pc.run('--status')).toBe(3)
    expect(await pc.run('--install')).toBe(0)
    expect(pc.lines.join()).toContain('This PC now answers')
    expect(pc.state.runKey).toBe(`C:\\Windows\\System32\\wscript.exe //B //Nologo //E:JScript "${pc.launcher}"`)
    expect(pc.state.commands.find(([program, action]) => program.endsWith('reg.exe') && action === 'add')![2]).toMatch(/^HKCU\\/)
    // Started by its full path, so nothing planted on PATH runs instead.
    expect(pc.state.commands.every(([program]) => program.startsWith('C:\\Windows\\System32\\'))).toBe(true)
    const script = readFileSync(pc.launcher, 'utf8')
    expect(script).toContain('npx-cli.js')
    expect(script + pc.state.commands.join() + pc.lines.join()).not.toContain('hush')

    expect(await pc.run('--status')).toBe(0)
    // Again replaces it; two would both answer.
    expect(await pc.run('--install')).toBe(0)
    expect(pc.state.launchers).toHaveLength(1)

    expect(await pc.run('--uninstall')).toBe(0)
    expect(pc.state).toMatchObject({ launchers: [], runKey: null })
    expect(existsSync(pc.key) || existsSync(pc.launcher)).toBe(false)
  })

  it('keeps the chosen model for every start until it is removed, and names it (ADEV-1365)', async () => {
    const pc = windows()
    expect(await pc.run('--install', '--model', 'sonnet')).toBe(0)
    expect(await pc.run('--status')).toBe(0)
    expect(pc.lines.at(-1)).toContain('Model: sonnet')
    expect(new ChatStore(join(pc.key, '..')).savedModel()).toBe('sonnet')
    await pc.run('--uninstall')
    await pc.run('--install')
    await pc.run('--status')
    expect(pc.lines.at(-1)).toContain('Model: opus')
  })

  it('makes the folder private to the user before the key is in it', async () => {
    const pc = windows()
    await pc.run('--install')
    expect(existsSync(pc.key)).toBe(true)
    expect(pc.state.keySavedBeforePrivate).toBe(false)
    // Reset first: the second command leaves anyone who has an entry of their own (ADEV-1367).
    expect(pc.state.commands.filter(([program]) => program.endsWith('icacls.exe')).map(([, ...args]) => args)).toEqual([
      [join(pc.key, '..'), '/reset', '/Q'],
      [join(pc.key, '..'), '/inheritance:r', '/grant:r', '*S-1-5-21-1-2-3-1001:(OI)(CI)F', '/Q'],
    ])
  })

  it.runIf(process.platform === 'win32')('leaves nobody else on the folder, on real Windows (ADEV-1367)', () => {
    const dir = join(home, 'real')
    mkdirSync(dir)
    const icacls = (...args: string[]) => execFileSync('C:\\Windows\\System32\\icacls.exe', args).toString()
    // Everyone signed in to this PC, by id because the name is translated.
    icacls(dir, '/grant', '*S-1-5-11:(OI)(CI)R', '/Q')
    expect(limitToThisUser(dir, process.env)).toBe(true)
    writeFileSync(join(dir, 'key.json'), '{}')
    for (const path of [dir, join(dir, 'key.json')]) {
      expect(icacls(path).match(/:\([^\r\n]*\)/g)).toHaveLength(1)
    }
  })

  it('saves no key when the folder cannot be made private', async () => {
    for (const pc of [windows({ icacls: 5 }), windows({ icacls: 5, reset: 0 }), windows({ reset: 5 })]) {
      expect(await pc.run('--install')).toBe(1)
      expect(existsSync(pc.key)).toBe(false)
      expect(pc.state.runKey).toBeNull()
    }
  })

  it('says so when it could not be stopped', async () => {
    const pc = windows({ unkillable: true })
    await pc.run('--install')
    expect(await pc.run('--uninstall')).toBe(1)
    expect(pc.lines.at(-1)).toContain('may still be running')
    expect(existsSync(pc.key)).toBe(false)
  })
})
