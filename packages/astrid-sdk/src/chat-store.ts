/**
 * What `astrid-agent chat` keeps on this computer (ADEV-1285): its id, the Astrid
 * key, agent and model it was set up with, one session id per conversation and agent, and the
 * empty folder the agent runs in. Readable by this user only.
 *
 * No agent's own login is ever read or stored here. The one token is for Claude Code, made by the
 * person for this and typed in with --claude-token (ADEV-1766).
 */

import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { DEFAULT_CHAT_HARNESS } from './chat-harness.js'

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

/** Claude's keep the plain id that versions before --harness wrote. */
const sessionKey = (channelId: string, harness: string) =>
  harness === DEFAULT_CHAT_HARNESS ? channelId : `${harness}:${channelId}`

const KEY_FILE = 'key.json'
const CLAUDE_TOKEN_FILE = 'claude-token.json'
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

  session(channelId: string, folder: string, harness: string): string | null {
    const saved = this.read<Sessions>(SESSIONS_FILE)?.[sessionKey(channelId, harness)]
    return saved?.folder === folder ? saved.sessionId : null
  }

  saveSession(channelId: string, session: SavedSession, harness: string): void {
    this.write(SESSIONS_FILE, { ...this.read<Sessions>(SESSIONS_FILE), [sessionKey(channelId, harness)]: session })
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

  /** The token from `claude setup-token` given for Messages, or null to use Claude Code's own login. */
  claudeToken(): string | null {
    const saved = this.read<{ token?: unknown }>(CLAUDE_TOKEN_FILE)?.token
    return typeof saved === 'string' && saved ? saved : null
  }

  saveClaudeToken(token: string): void {
    this.write(CLAUDE_TOKEN_FILE, { token })
  }

  forgetClaudeToken(): void {
    rmSync(join(this.dir, CLAUDE_TOKEN_FILE), { force: true })
  }

  /** The agent it was set up with. One set up before --harness existed is Claude. */
  savedHarness(): string {
    const saved = this.read<{ harness?: unknown }>(MODEL_FILE)?.harness
    return typeof saved === 'string' && saved ? saved : DEFAULT_CHAT_HARNESS
  }

  /** The model that agent was set up with, or null when --install has not saved one. */
  savedModel(): string | null {
    const saved = this.read<{ model?: unknown }>(MODEL_FILE)?.model
    return typeof saved === 'string' && saved ? saved : null
  }

  /** Together, because a model name means something to one agent only. */
  saveChoice(harness: string, model: string): void {
    this.write(MODEL_FILE, { harness, model })
  }

  forgetChoice(): void {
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
