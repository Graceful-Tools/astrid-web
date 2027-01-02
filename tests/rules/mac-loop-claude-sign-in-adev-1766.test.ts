/**
 * ADEV-1766: the Mac loop starts `claude` with the year-long sign-in saved on that Mac, and
 * nothing else it starts, nor its log, ever sees the value.
 *
 * The real script runs here with stand-ins for `tsx` and `claude`. Its first lines are zsh's own,
 * so without zsh (CI) only the line that finds the repository is replaced, and bash runs the rest.
 */
import { spawnSync } from 'child_process'
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const TOKEN = 'sk-ant-oat01-a-year-long-secret'
const shell = existsSync('/bin/zsh') ? '/bin/zsh' : 'bash'

let root: string
let home: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mac-loop-'))
  home = join(root, 'home')
  mkdirSync(home)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function executable(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  chmodSync(file, 0o755)
}

const tokenFile = () => join(home, 'Library', 'Application Support', 'Astrid', 'claude-sign-in', 'token')
function saveToken(mode: number, text = `${TOKEN}\n`) {
  mkdirSync(dirname(tokenFile()), { recursive: true })
  writeFileSync(tokenFile(), text)
  chmodSync(tokenFile(), mode)
}

function runLoop() {
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'scripts', 'lib'), { recursive: true })
  for (const lib of ['runner-busy.sh', 'claude-sign-in.sh']) {
    copyFileSync(join(process.cwd(), 'scripts', 'lib', lib), join(repo, 'scripts', 'lib', lib))
  }
  const source = readFileSync(join(process.cwd(), 'scripts', 'fixall-mac-loop.sh'), 'utf8')
  const found = 'REPO="${0:A:h:h}"'
  expect(source).toContain(found)
  const loop = join(repo, 'scripts', 'fixall-mac-loop.sh')
  writeFileSync(loop, source.replace(found, `REPO="${repo}"`))

  const others = join(root, 'others.txt')
  const claude = join(root, 'claude.txt')
  executable(join(repo, 'node_modules', '.bin', 'tsx'), `#!/bin/sh\necho "$1 token=\${CLAUDE_CODE_OAUTH_TOKEN:-none}" >> "${others}"\n`)
  executable(join(root, 'claude'), `#!/bin/sh\necho "token=\${CLAUDE_CODE_OAUTH_TOKEN:-none}" > "${claude}"\necho "args=$*" >> "${claude}"\n`)

  // To a file, because the watchdog's `sleep` outlives the script and would hold a pipe open.
  const logFile = join(root, 'log.txt')
  const log = openSync(logFile, 'w')
  const { status } = spawnSync(shell, [loop], {
    stdio: ['ignore', log, log],
    env: {
      PATH: process.env.PATH, HOME: home, TMPDIR: root, NODE_ENV: 'test',
      CLAUDE_BIN: join(root, 'claude'), FIXALL_PS_CMD: 'true', FIXALL_CAFFEINATE: '', FIXALL_MAX_MINUTES: '1',
    },
  })
  closeSync(log)
  return { status, log: readFileSync(logFile, 'utf8'), claude: readFileSync(claude, 'utf8'), others: readFileSync(others, 'utf8') }
}

describe('the Mac loop and the saved Claude sign-in (ADEV-1766)', () => {
  it('gives the saved token to claude alone, and never logs it or passes it as an argument', () => {
    saveToken(0o600)
    const run = runLoop()
    expect(run.status, run.log).toBe(0)
    expect(run.claude).toContain(`token=${TOKEN}\n`)
    expect(run.claude.split('args=')[1]).not.toContain(TOKEN)
    expect(run.log).toContain('RESULT: OK')
    expect(run.log).toContain('uses the saved year-long sign-in')
    expect(run.log).not.toContain(TOKEN)
    expect(run.others).toContain('fixall-session.ts')
    expect(run.others).not.toContain(TOKEN)
  })

  it("keeps the Mac's own sign-in when there is no file", () => {
    const run = runLoop()
    expect(run.status, run.log).toBe(0)
    expect(run.claude).toContain('token=none')
    expect(run.log).not.toContain('sign-in')
  })

  it.each([0o644, 0o640, 0o604, 0o660])('ignores a file others can read (%o), and says so without the value', mode => {
    saveToken(mode)
    const run = runLoop()
    expect(run.status, run.log).toBe(0)
    expect(run.claude).toContain('token=none')
    expect(run.log).toContain('so it is not used')
    expect(run.log).not.toContain(TOKEN)
  })

  it('ignores a link to a file, and an empty file', () => {
    saveToken(0o600)
    renameSync(tokenFile(), join(root, 'elsewhere'))
    symlinkSync(join(root, 'elsewhere'), tokenFile())
    expect(runLoop().claude).toContain('token=none')

    rmSync(tokenFile())
    saveToken(0o600, '\n')
    const run = runLoop()
    expect(run.claude).toContain('token=none')
    expect(run.log).toContain('is empty')
  })
})
