/**
 * Starting `astrid-agent chat` at sign-in on a Mac, as a launchd user agent (ADEV-1285).
 * No key is written here: the helper reads the one it saved, readable by this user only.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

type Env = Record<string, string | undefined>
/** Runs a program to its end, without a shell; injected by tests. */
export type Exec = (command: string, args: string[]) => { code: number | null; stdout: string }

export const CHAT_SERVICE_LABEL = 'cc.astrid.chat'
/** The first version that tells Claude Code who is asking and what day it is; a plain @1 lets npx reuse an older copy it already has. */
export const CHAT_PACKAGE = '@gracefultools/astrid-sdk@1.3'
const BOOTSTRAP_ATTEMPTS = 5

export const systemExec: Exec = (command, args) => {
  const { status, stdout } = spawnSync(command, args, { encoding: 'utf8', windowsHide: true })
  return { code: status, stdout: stdout ?? '' }
}

const xml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function chatServicePlist(options: { args: string[]; path: string; log: string }): string {
  // Through npx, so it survives a cleared npx cache; through env, so a Node upgrade does not break it.
  const command = ['/usr/bin/env', 'npx', '--yes', `--package=${CHAT_PACKAGE}`, 'astrid-agent', 'chat', ...options.args]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${CHAT_SERVICE_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${command.map(part => `        <string>${xml(part)}</string>`).join('\n')}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>${xml(options.path)}</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>60</integer>
    <key>StandardOutPath</key>
    <string>${xml(options.log)}</string>
    <key>StandardErrorPath</key>
    <string>${xml(options.log)}</string>
</dict>
</plist>
`
}

export class ChatService {
  readonly setup: string
  readonly log: string
  private readonly domain = `gui/${process.getuid?.() ?? 0}`

  constructor(private readonly env: Env, private readonly exec: Exec = systemExec) {
    const library = join(env.HOME || homedir(), 'Library')
    this.setup = join(library, 'LaunchAgents', `${CHAT_SERVICE_LABEL}.plist`)
    this.log = join(library, 'Logs', 'astrid-chat.log')
  }

  /** Start it now and at every sign-in, replacing one set up earlier. False when macOS refused. */
  install(args: string[]): boolean {
    for (const file of [this.setup, this.log]) mkdirSync(dirname(file), { recursive: true })
    // launchd starts programs with a bare PATH; this one finds npx and claude as the person's terminal does.
    writeFileSync(this.setup, chatServicePlist({ args, path: this.env.PATH ?? '/usr/bin:/bin', log: this.log }), { mode: 0o600 })
    this.exec('launchctl', ['bootout', `${this.domain}/${CHAT_SERVICE_LABEL}`])
    // An earlier one may still be stopping, and launchd refuses a second until it has.
    for (let attempt = 1; attempt <= BOOTSTRAP_ATTEMPTS; attempt++) {
      if (this.exec('launchctl', ['bootstrap', this.domain, this.setup]).code === 0) return true
      this.exec('/bin/sleep', ['2'])
    }
    return false
  }

  uninstall(): boolean {
    this.exec('launchctl', ['bootout', `${this.domain}/${CHAT_SERVICE_LABEL}`])
    rmSync(this.setup, { force: true })
    return true
  }

  status(): 'running' | 'stopped' | 'not-installed' {
    if (!existsSync(this.setup)) return 'not-installed'
    const { code, stdout } = this.exec('launchctl', ['print', `${this.domain}/${CHAT_SERVICE_LABEL}`])
    return code === 0 && /state = running/.test(stdout) ? 'running' : 'stopped'
  }
}
