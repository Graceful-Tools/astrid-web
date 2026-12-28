/**
 * `astrid-agent chat`: answers the person's Messages through the Claude Code on
 * this computer, for "I run it" (ADEV-1285, server side ADEV-1284).
 *
 * It checks in on a timer, and at once when the live event stream says a message
 * is waiting, so anything sent while the computer was off is picked up too. The
 * server lets one computer claim a message and saves one reply, whatever crashes
 * or retries happen here. Messages are answered one at a time, oldest first.
 */

import { AstridApiError, type AstridClient } from './client.js'
import {
  claudeArgs,
  claudeEnv,
  problemReply,
  readClaudeExit,
  type ChatPermissions,
  type ClaudeResult,
  type StartClaude,
} from './chat-claude.js'
import type { ChatStore } from './chat-store.js'
import type { PendingChatMessage } from './types.js'

const RUN_LIMIT_MS = 10 * 60_000
/** How long to leave a message alone after giving it back, and how many runs may fail before saying so. */
const RETRY_AFTER_MS = 60_000
const MAX_FAILED_RUNS = 2
const REPLY_ATTEMPTS = 5
const DEFAULT_CHECK_IN_SECONDS = 45
const MAX_RECONNECT_MS = 60_000

export interface ChatDeps {
  client: AstridClient
  store: ChatStore
  startClaude: StartClaude
  env: Record<string, string | undefined>
  log: (line: string) => void
  signal: AbortSignal
}

export interface ChatOptions {
  computerName?: string
  model: string
  permissions: ChatPermissions
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The key itself was refused, so trying again cannot help. */
export const isKeyRefused = (error: unknown) => error instanceof AstridApiError && [401, 403].includes(error.status)

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** A wait that `ring` ends early; a ring while nobody waits is kept for the next wait. */
class Doorbell {
  private rung = false
  private wake: AbortController | null = null

  ring(): void {
    this.rung = true
    this.wake?.abort()
  }

  async wait(ms: number, signal: AbortSignal): Promise<void> {
    if (!this.rung) {
      this.wake = new AbortController()
      await sleep(ms, AbortSignal.any([signal, this.wake.signal]))
      this.wake = null
    }
    this.rung = false
  }
}

/** Keep the live stream open, ringing when a message waits and after every reconnect, which may have missed one. */
async function listen(doorbell: Doorbell, { client, signal, log }: ChatDeps): Promise<void> {
  let delay = 1_000
  while (!signal.aborted) {
    try {
      await client.followEvents(event => {
        const state = (event.data as { state?: unknown } | undefined)?.state
        if (event.type === 'connected' || (event.type === 'chat_computer_updated' && state === 'waiting')) {
          delay = 1_000
          doorbell.ring()
        }
      }, signal)
    } catch (error) {
      if (signal.aborted) return
      if (delay === 1_000) log(`CHAT: live connection lost, checking on a timer (${describe(error)})`)
      delay = Math.min(delay * 2, MAX_RECONNECT_MS)
    }
    await sleep(delay, signal)
  }
}

type Outcome = 'answered' | 'gone' | 'released'

/** Run Claude Code in the conversation's own session, or in a new one when that cannot be resumed. */
async function askClaude(
  message: PendingChatMessage,
  senderName: string | null | undefined,
  { model, permissions }: ChatOptions,
  { client, store, startClaude, env, log }: ChatDeps,
  stop: AbortSignal,
): Promise<ClaudeResult> {
  const cwd = permissions.folder ?? store.workspace
  const input = message.listId ? `(Sent in the Astrid list with id ${message.listId}.)\n\n${message.content}` : message.content

  // This computer is the sender's, so its clock and time zone are theirs.
  const person = { name: senderName, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', now: new Date() }

  const run = async (resume: string | null): Promise<ClaudeResult> => {
    const mcpConfig = store.writeMcpConfig(client.origin, await client.accessToken())
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const claude = startClaude(claudeArgs({ mcpConfig, resume, model, permissions, person }), { cwd, env: claudeEnv(env), input })
      const kill = () => claude.kill()
      timer = setTimeout(() => { timedOut = true; kill() }, RUN_LIMIT_MS)
      if (stop.aborted) kill()
      stop.addEventListener('abort', kill, { once: true })
      const exit = await claude.finished
      stop.removeEventListener('abort', kill)
      return timedOut ? { ok: false, problem: 'timeout', detail: '' } : readClaudeExit(exit, model)
    } finally {
      clearTimeout(timer)
      store.removeMcpConfig(mcpConfig)
    }
  }

  const resume = store.session(message.channelId, cwd)
  let result = await run(resume)
  if (resume && !result.ok && result.problem === 'failed' && !stop.aborted) {
    log(`CHAT ${message.messageId}: could not resume the conversation, starting a new one`)
    result = await run(null)
  }
  if (result.ok && result.sessionId) store.saveSession(message.channelId, { sessionId: result.sessionId, folder: cwd })
  return result
}

async function answer(
  message: PendingChatMessage,
  senderName: string | null | undefined,
  failedBefore: number,
  options: ChatOptions,
  deps: ChatDeps,
): Promise<Outcome> {
  const { client, store, log, signal } = deps
  const { messageId } = message
  const computerId = store.computerId()
  const claim = await client.chatRequest(messageId, { action: 'claim', computerId })
  if (!claim.ok || !claim.claimToken) return 'gone'
  const held = { computerId, claimToken: claim.claimToken }
  log(`CHAT ${messageId}: answering`)

  // While Claude Code works: the renewals keep the claim and the "working" state.
  const lost = new AbortController()
  const heartbeat = setInterval(() => {
    client.chatRequest(messageId, { action: 'heartbeat', ...held })
      .then(renewed => { if (!renewed.ok) lost.abort() })
      // A renewal that did not get through is not a lost claim; the next one tries again.
      .catch(error => log(`CHAT ${messageId}: could not renew (${describe(error)})`))
  }, (claim.renewSeconds ?? 20) * 1000)

  const giveBack = async (): Promise<Outcome> => {
    await client.chatRequest(messageId, { action: 'release', ...held }).catch(() => undefined)
    return 'released'
  }

  try {
    const result = await askClaude(message, senderName, options, deps, AbortSignal.any([signal, lost.signal]))
    if (lost.signal.aborted) return 'gone'
    if (signal.aborted) return await giveBack()
    if (!result.ok) {
      log(`CHAT ${messageId}: ${result.problem}${result.detail ? ` — ${result.detail}` : ''}`)
      if (result.problem === 'failed' && failedBefore + 1 < MAX_FAILED_RUNS) return await giveBack()
    }
    const content = result.ok ? result.text : problemReply(result.problem, result.detail, options.model)

    for (let attempt = 1; attempt <= REPLY_ATTEMPTS && !lost.signal.aborted; attempt++) {
      try {
        const sent = await client.chatRequest(messageId, { action: 'reply', ...held, content })
        log(`CHAT ${messageId}: ${sent.ok ? 'answered' : 'no longer ours to answer'}`)
        return sent.ok ? 'answered' : 'gone'
      } catch (error) {
        log(`CHAT ${messageId}: could not send the reply (${describe(error)})`)
        if (signal.aborted) break
        await sleep(attempt * 2_000, signal)
      }
    }
    return await giveBack()
  } catch (error) {
    log(`CHAT ${messageId}: ${describe(error)}`)
    return await giveBack()
  } finally {
    clearInterval(heartbeat)
  }
}

/** Runs until `signal` aborts. Throws only when the server refuses the key. */
export async function runChat(options: ChatOptions, deps: ChatDeps): Promise<void> {
  const { client, store, log, signal } = deps
  const computer = { computerId: store.computerId(), ...(options.computerName ? { name: options.computerName } : {}) }
  const doorbell = new Doorbell()
  const ended = new AbortController()
  const listening = listen(doorbell, { ...deps, signal: AbortSignal.any([signal, ended.signal]) })
  /** Messages given back: how often a run failed, and when to try again. */
  const givenBack = new Map<string, { runs: number; retryAt: number }>()
  let offered: boolean | null = null

  try {
    while (!signal.aborted) {
      let waitSeconds = DEFAULT_CHECK_IN_SECONDS
      let answered = false
      try {
        const { enabled, pending, checkInSeconds, person } = await client.chatCheckIn(computer)
        waitSeconds = checkInSeconds || DEFAULT_CHECK_IN_SECONDS
        if (enabled !== offered) {
          log(enabled ? 'CHAT: ready, waiting for messages' : 'CHAT: "I run it" is not chosen for Messages in Astrid settings, so nothing arrives here')
          offered = enabled
        }
        for (const message of pending) {
          if (signal.aborted) break
          const earlier = givenBack.get(message.messageId)
          if (earlier && earlier.retryAt > Date.now()) continue
          const outcome = await answer(message, person?.name, earlier?.runs ?? 0, options, deps)
          if (outcome === 'released') {
            givenBack.set(message.messageId, { runs: (earlier?.runs ?? 0) + 1, retryAt: Date.now() + RETRY_AFTER_MS })
          } else {
            givenBack.delete(message.messageId)
            answered ||= outcome === 'answered'
          }
        }
      } catch (error) {
        if (isKeyRefused(error)) throw error
        log(`CHAT: could not check in (${describe(error)})`)
      }
      // More may have arrived while that was being answered.
      if (!answered) await doorbell.wait(waitSeconds * 1000, signal)
    }
  } finally {
    ended.abort()
    await listening
  }
}
