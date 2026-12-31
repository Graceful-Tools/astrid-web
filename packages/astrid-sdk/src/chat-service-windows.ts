/**
 * Starting `astrid-agent chat` at sign-in on Windows (ADEV-1308), beside the Mac version in
 * ./chat-service.ts. The current user's `Run` key starts it, which needs no administrator; a
 * scheduled task at sign-in does. That key opens a small script in Windows Script Host, which
 * has no window of its own, runs the helper without one and starts it again when it stops.
 * No key is written here: the helper reads the one it saved.
 */

import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, win32 } from 'node:path'

import { envPath } from './chat-claude.js'
import { CHAT_PACKAGE, CHAT_SERVICE_LABEL, systemExec, type Exec } from './chat-service.js'

type Env = Record<string, string | undefined>

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'

/** By full path, so nothing with the same name earlier on PATH runs instead. */
export const system = (env: Env, ...program: string[]) => win32.join(env.SystemRoot || 'C:\\Windows', 'System32', ...program)

/** One argument, quoted the way Windows programs read their command line. */
const quoted = (arg: string) => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`

/** A string in the script. ASCII only, because Script Host does not read UTF-8. */
const literal = (text: string) =>
  JSON.stringify(text).replace(/[^\x20-\x7e]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

/** Written for Windows Script Host's JScript, which is much older than JavaScript today. */
export function chatLauncherScript(options: { command: string[]; path: string; log: string }): string {
  // Run() replaces %NAME% with that variable, so a real percent sign goes through one of its own.
  const command = options.command.map(quoted).join(' ').replace(/%/g, '%ASTRID_PERCENT%')
  return `// Starts the Astrid Messages helper. Made by: astrid-agent chat --install
var shell = new ActiveXObject('WScript.Shell');
var files = new ActiveXObject('Scripting.FileSystemObject');
var self = WScript.ScriptFullName;
if (WScript.Arguments.length > 0) {
  // "start": leave a copy running and return, so that --install can finish.
  shell.Run('"' + WScript.FullName + '" //B //Nologo //E:JScript "' + self + '"', 0, false);
  WScript.Quit(0);
}
var env = shell.Environment('PROCESS');
env.Item('PATH') = ${literal(options.path)};
env.Item('ASTRID_PERCENT') = '%';
env.Item('ASTRID_CHAT_LOG') = ${literal(options.log)};
shell.CurrentDirectory = files.GetParentFolderName(self);
while (files.FileExists(self)) {
  var ended;
  try {
    ended = 'stopped with code ' + shell.Run(${literal(command)}, 0, true);
  } catch (error) {
    ended = 'could not start: ' + error.message;
  }
  try {
    var log = files.OpenTextFile(${literal(options.log)}, 8, true);
    log.WriteLine('CHAT: the helper ' + ended + '. Starting it again in a minute.');
    log.Close();
  } catch (ignored) {}
  WScript.Sleep(60000);
}
`
}

/** npx's own program, which Node can run without the shell that `npx.cmd` needs. */
function npxProgram(env: Env): string | null {
  const beside = env.npm_execpath ? [join(dirname(env.npm_execpath), 'npx-cli.js')] : []
  const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js')
  return [...beside, bundled].find(file => existsSync(file)) ?? null
}

export class WindowsChatService {
  readonly setup: string
  readonly log: string

  constructor(dir: string, private readonly env: Env, private readonly exec: Exec = systemExec) {
    this.setup = join(dir, `${CHAT_SERVICE_LABEL}.js`)
    this.log = join(dir, 'astrid-chat.log')
  }

  /** Start it now and at every sign-in, replacing one set up earlier. False when that did not work. */
  install(args: string[]): boolean {
    const npx = npxProgram(this.env)
    if (!npx || !this.uninstall()) return false
    const command = [process.execPath, npx, '--yes', `--package=${CHAT_PACKAGE}`, 'astrid-agent', 'chat', ...args]
    writeFileSync(this.setup, chatLauncherScript({ command, path: envPath(this.env), log: this.log }))
    const host = system(this.env, 'wscript.exe')
    const launch = ['//B', '//Nologo', '//E:JScript', this.setup]
    const atSignIn = [host, ...launch.slice(0, 3)].join(' ') + ` "${this.setup}"`
    return this.exec(system(this.env, 'reg.exe'), ['add', RUN_KEY, '/v', CHAT_SERVICE_LABEL, '/t', 'REG_SZ', '/d', atSignIn, '/f']).code === 0
      && this.exec(host, [...launch, 'start']).code === 0
      && Boolean(this.launchers()?.length)
  }

  /** False when it may still be running. */
  uninstall(): boolean {
    this.exec(system(this.env, 'reg.exe'), ['delete', RUN_KEY, '/v', CHAT_SERVICE_LABEL, '/f'])
    // Gone first, so a launcher that is waiting to start the helper again ends instead.
    rmSync(this.setup, { force: true })
    for (const { pid } of this.launchers() ?? []) {
      this.exec(system(this.env, 'taskkill.exe'), ['/PID', pid, '/T', '/F'])
    }
    return this.launchers()?.length === 0
  }

  status(): 'running' | 'stopped' | 'not-installed' {
    if (!existsSync(this.setup)) return 'not-installed'
    return this.launchers()?.some(({ helpers }) => helpers > 0) ? 'running' : 'stopped'
  }

  /** The running launchers and how many programs each has started, or null when Windows did not say. */
  private launchers(): Array<{ pid: string; helpers: number }> | null {
    const file = `'${this.setup.replace(/['\u2018-\u201b]/g, '$&$&')}'`
    const { code, stdout } = this.exec(system(this.env, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', [
      "$ErrorActionPreference = 'Stop'",
      `Get-CimInstance Win32_Process -Filter 'Name=''wscript.exe''' | Where-Object { $_.CommandLine -and $_.CommandLine.Contains(${file}) } | ForEach-Object { '{0} {1}' -f $_.ProcessId, @(Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $_.ProcessId)).Count }`,
    ].join('; ')])
    if (code !== 0) return null
    return [...stdout.matchAll(/^(\d+) (\d+)\s*$/gm)].map(([, pid, helpers]) => ({ pid, helpers: Number(helpers) }))
  }
}

/** Leave this folder, and what is written in it later, to the signed-in Windows user alone. */
export function limitToThisUser(dir: string, env: Env, exec: Exec = systemExec): boolean {
  // By id, not name: a name can be shared by a local and a domain account.
  const user = /"(S-1-[\d-]+)"/.exec(exec(system(env, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh']).stdout)?.[1]
  if (!user) return false
  const icacls = (...args: string[]) => exec(system(env, 'icacls.exe'), [dir, ...args, '/Q']).code === 0
  // Reset first. The second command removes inherited entries, but not those the folder has of its
  // own, and Windows gives a new folder some for SYSTEM and Administrators (ADEV-1367).
  return icacls('/reset') && icacls('/inheritance:r', '/grant:r', `*${user}:(OI)(CI)F`)
}
