/**
 * What `astrid-agent chat` keeps on this computer (ADEV-1285): its id, the Astrid
 * key and model it was set up with, one Claude Code session id per conversation, and the
 * empty folder Claude Code runs in. Readable by this user only.
 *
 * No Claude login or token is ever read or stored here.
 */

import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

type Env = Record<string, string | undefined>

export function defaultChatDir(env: Env, platform: NodeJS.Platform = process.platform): string {
  const home = env.HOME || homedir()
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Astrid', 'chat')
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Astrid', 'chat')
  return join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'astrid', 'chat')
}

interface SavedSession {
  sessionId: string
  /** Claude Code files a session under its folder, so it resumes only from there. */
  folder: string
}

type Sessions = Record<string, SavedSession>

const KEY_FILE = 'key.json'
const MODEL_FILE = 'model.json'
const SESSIONS_FILE = 'sessions.json'
const COMPUTER_FILE = 'computer.json'

export class ChatStore {
  /** Empty and owned by the helper, so no project's files, hooks or servers are in reach. */
  readonly workspace: string

  constructor(readonly dir: string) {
    this.workspace = join(dir, 'workspace')
    mkdirSync(this.workspace, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
  }

  private read<T>(name: string): T | null {
    try {
      return JSON.parse(readFileSync(join(this.dir, name), 'utf8')) as T
    } catch {
      return null
    }
  }

  /** Written beside and moved into place, so a crash never leaves half a file. */
  private write(name: string, value: unknown): string {
    const file = join(this.dir, name)
    const draft = `${file}.${process.pid}.tmp`
    writeFileSync(draft, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    renameSync(draft, file)
    return file
  }

  computerId(): string {
    const saved = this.read<{ id?: unknown }>(COMPUTER_FILE)?.id
    if (typeof saved === 'string' && saved) return saved
    const id = randomUUID()
    this.write(COMPUTER_FILE, { id })
    return id
  }

  session(channelId: string, folder: string): string | null {
    const saved = this.read<Sessions>(SESSIONS_FILE)?.[channelId]
    return saved?.folder === folder ? saved.sessionId : null
  }

  saveSession(channelId: string, session: SavedSession): void {
    this.write(SESSIONS_FILE, { ...this.read<Sessions>(SESSIONS_FILE), [channelId]: session })
  }

  /** The saved Astrid key, as the environment variables `astrid-agent` reads. */
  savedKey(): Env {
    return this.read<Env>(KEY_FILE) ?? {}
  }

  saveKey(key: Env): void {
    this.write(KEY_FILE, key)
  }

  forgetKey(): void {
    rmSync(join(this.dir, KEY_FILE), { force: true })
  }

  /** The model it was set up with, or null when --install has not saved one. */
  savedModel(): string | null {
    const saved = this.read<{ model?: unknown }>(MODEL_FILE)?.model
    return typeof saved === 'string' && saved ? saved : null
  }

  saveModel(model: string): void {
    this.write(MODEL_FILE, { model })
  }

  forgetModel(): void {
    rmSync(join(this.dir, MODEL_FILE), { force: true })
  }

  /** The Astrid server for one Claude Code run. It holds a token, so remove it afterwards. */
  writeMcpConfig(origin: string, token: string): string {
    return this.write(`mcp-${process.pid}.json`, {
      mcpServers: { astrid: { type: 'http', url: `${origin}/mcp`, headers: { Authorization: `Bearer ${token}` } } },
    })
  }

  removeMcpConfig(file: string): void {
    rmSync(file, { force: true })
  }
}
