/**
 * The partner service protocol: check in, claim a waiting message, keep the claim alive while
 * the agent works, post its answer. The contract is docs/API_CONTRACT.md, "Messages answered
 * by the deployment's own service".
 */

import type { Agent, Question } from './agent.ts'
import { keepSecret, reason, type Log } from './log.ts'
import { taskTools, type AsPerson } from './task-tools.ts'

export interface ServiceSettings {
  /** Where the app is, such as http://app:3000. */
  appUrl: string
  clientId: string
  clientSecret: string
  /** Names this process in the audit trail. Give each replica its own. */
  workerId: string
  /** How many messages to answer side by side. */
  atOnce: number
  /** An answer that takes longer than this is given up. A claim lasts ten minutes at most. */
  answerSeconds: number
}

export interface Service {
  /** Resolves after `stop`, once nothing is left unfinished. */
  run(): Promise<void>
  /** Takes nothing new and hands back what is not finished, so another process can answer it. */
  stop(): void
}

interface Claim {
  claimToken: string
  leaseExpiresAt: string
  renewSeconds: number
  accessToken: string
  message: { id: string; channelId: string; listId: string | null; content: string }
  person: { id: string; name: string | null }
  agent: { id: string; name: string | null }
}

type Reply = { status: number; body: any }

const REQUEST_MS = 30_000
/** After the app refuses the service (suspended, or not set up yet), ask this often. */
const REFUSED_SECONDS = 15
const ATTEMPTS = 2
const EARLIER_MESSAGES = 20
const APOLOGY = "Sorry, I couldn't answer that. Please try again."
const HALF_DONE = "Sorry, something went wrong before I finished. I may have changed some of your tasks already, so please check them before you ask again."

export function createService(
  settings: ServiceSettings,
  agent: Agent,
  log: Log,
  /** Called each time the app lets the service check in. */
  onCheckIn: (at: number) => void = () => {},
): Service {
  const base = settings.appUrl.replace(/\/+$/, '')
  const stopping = new AbortController()
  const working = new Map<string, Promise<void>>()
  const failures = new Map<string, number>()
  let login: string | null = null
  let forgetLogin = () => {}

  /** Resolves early when the service stops. */
  const pause = (seconds: number, signal = stopping.signal) => new Promise<void>(resolve => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, seconds * 1000)
    signal.addEventListener('abort', done)
  })

  async function send(method: string, path: string, token: string | null, body?: unknown, signal?: AbortSignal): Promise<Reply> {
    const timeout = AbortSignal.timeout(REQUEST_MS)
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { 'x-oauth-token': token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      // A redirect would carry the token somewhere else.
      redirect: 'error',
    })
    return { status: response.status, body: await response.json().catch(() => ({})) }
  }

  async function logIn(): Promise<string> {
    const { status, body } = await send('POST', '/api/v1/oauth/token', null, {
      grant_type: 'client_credentials', client_id: settings.clientId, client_secret: settings.clientSecret,
    })
    if (status !== 200 || typeof body.access_token !== 'string') throw new Error(`the app refused the login: HTTP ${status}`)
    forgetLogin()
    forgetLogin = keepSecret(body.access_token)
    return (login = body.access_token)
  }

  /** As the service. A login that ran out is renewed once. */
  async function asService(path: string, body: unknown): Promise<Reply> {
    const token = login ?? (await logIn())
    const reply = await send('POST', path, token, body)
    if (reply.status !== 401) return reply
    if (login === token) login = null
    return send('POST', path, login ?? (await logIn()), body)
  }

  const act = (messageId: string, body: Record<string, unknown>) =>
    asService(`/api/v1/chat/service/requests/${encodeURIComponent(messageId)}`, { workerId: settings.workerId, ...body })

  /** Renews the claim until `finished`, and aborts `lost` once it cannot be. */
  async function keepAlive(messageId: string, claim: Claim, finished: AbortSignal, lost: AbortController): Promise<void> {
    let expiresAt = Date.parse(claim.leaseExpiresAt)
    while (!finished.aborted) {
      await pause(claim.renewSeconds, finished)
      if (finished.aborted) return
      const reply = await act(messageId, { action: 'heartbeat', claimToken: claim.claimToken }).catch(() => null)
      if (reply?.status === 200) expiresAt = Date.parse(reply.body.leaseExpiresAt)
      // Refused: suspended, or someone else has it. Unreachable: keep trying until the claim is over.
      else if ((reply && reply.status < 500) || Date.now() >= expiresAt) return lost.abort(new Error('the claim was lost'))
    }
  }

  /** The conversation before this message. An answer without it is better than none. */
  async function earlier(call: AsPerson, message: Claim['message']): Promise<Question['earlier']> {
    const { status, body } = await call('GET', `/api/v1/chat/channels/${encodeURIComponent(message.channelId)}/messages?limit=${EARLIER_MESSAGES}`)
      .catch(() => ({ status: 0, body: null }))
    if (status !== 200) return []
    const messages = body.messages as Array<{ id: string; content: string; author?: { name?: string | null; isAIAgent?: boolean } }>
    const asked = messages.findIndex(m => m.id === message.id)
    return messages
      .slice(0, asked < 0 ? undefined : asked)
      .filter(m => m.content?.trim())
      .map(m => ({ from: m.author?.name ?? 'Someone', byAssistant: m.author?.isAIAgent === true, text: m.content }))
  }

  /**
   * True once the reply is posted. A retry by the same claim posts nothing twice. One that does
   * not get through gives the message back, so it does not wait for the claim to run out.
   */
  async function post(messageId: string, claimToken: string, content: string): Promise<boolean> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const reply = await act(messageId, { action: 'reply', claimToken, content }).catch(() => null)
      if (reply && reply.status < 300) return true
      if (reply && reply.status < 500 && reply.status !== 429) {
        log('warn', 'reply-refused', { messageId, status: reply.status })
        return false
      }
      if (stopping.signal.aborted) break
      await pause(2 ** attempt)
    }
    log('warn', 'reply-not-delivered', { messageId })
    await act(messageId, { action: 'release', claimToken })
    return false
  }

  /** The agent's answer, or a rejection as soon as `signal` aborts, whether or not the agent listens to it. */
  function ask(question: Question): Promise<string> {
    const { signal } = question
    return new Promise((resolve, reject) => {
      const giveUp = () => reject(signal.reason)
      if (signal.aborted) return giveUp()
      signal.addEventListener('abort', giveUp, { once: true })
      Promise.resolve().then(() => agent.answer(question)).then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', giveUp))
    })
  }

  async function handle(messageId: string): Promise<void> {
    const claimed = await act(messageId, { action: 'claim' })
    if (claimed.status !== 200) {
      // 409: another replica has it, or it was answered.
      if (claimed.status !== 409) log('warn', 'claim-refused', { messageId, status: claimed.status, reason: claimed.body.reason })
      return
    }
    const claim = claimed.body as Claim
    const forgetToken = keepSecret(claim.accessToken)
    const forgetClaim = keepSecret(claim.claimToken)
    const startedAt = Date.now()
    const finished = new AbortController()
    const lost = new AbortController()
    const signal = AbortSignal.any([lost.signal, stopping.signal, AbortSignal.timeout(settings.answerSeconds * 1000)])
    const alive = keepAlive(messageId, claim, finished.signal, lost)
    const call: AsPerson = (method, path, body) => send(method, path, claim.accessToken, body, signal)
    const { tools, changedSomething } = taskTools(call, messageId)

    try {
      let content: string
      try {
        content = (await ask({
          text: claim.message.content,
          earlier: await earlier(call, claim.message),
          person: { name: claim.person.name },
          assistant: { name: claim.agent.name },
          shared: claim.message.listId !== null,
          tools,
          signal,
        })).trim()
        if (!content) throw new Error('the agent gave an empty answer')
      } catch (error) {
        if (lost.signal.aborted) return log('warn', 'claim-lost', { messageId })
        const tried = (failures.get(messageId) ?? 0) + 1
        log('warn', 'answer-failed', { messageId, tried, reason: reason(error) })
        // Another attempt would repeat what the first one changed, so say so instead.
        if (!changedSomething()) {
          if (stopping.signal.aborted || tried < ATTEMPTS) {
            if (!stopping.signal.aborted) failures.set(messageId, tried)
            await act(messageId, { action: 'release', claimToken: claim.claimToken })
            return
          }
        }
        content = changedSomething() ? HALF_DONE : APOLOGY
      }
      if (await post(messageId, claim.claimToken, content)) {
        failures.delete(messageId)
        log('info', 'answered', { messageId, ms: Date.now() - startedAt })
      }
    } finally {
      finished.abort()
      await alive
      forgetToken()
      forgetClaim()
    }
  }

  /** Seconds until the next check-in. */
  async function checkIn(): Promise<number> {
    const { status, body } = await asService('/api/v1/chat/service', {})
    if (status !== 200) {
      // Suspended or not set up yet. Keep asking: when it is approved again, work goes on.
      log('warn', 'refused', { status, reason: body.reason ?? body.error })
      return REFUSED_SECONDS
    }
    onCheckIn(Date.now())
    const waiting = (body.pending as Array<{ messageId: string }>).map(({ messageId }) => messageId)
    for (const messageId of failures.keys()) {
      if (!waiting.includes(messageId) && !working.has(messageId)) failures.delete(messageId)
    }
    for (const messageId of waiting) {
      if (stopping.signal.aborted || working.size >= settings.atOnce) break
      if (working.has(messageId)) continue
      working.set(messageId, handle(messageId)
        .catch(error => log('error', 'message-failed', { messageId, reason: reason(error) }))
        .finally(() => working.delete(messageId)))
    }
    return body.checkInSeconds
  }

  keepSecret(settings.clientSecret)
  return {
    async run() {
      while (!stopping.signal.aborted) {
        const seconds = await checkIn().catch(error => {
          log('warn', 'check-in-failed', { reason: reason(error) })
          return 5
        })
        await pause(seconds)
      }
      await Promise.all(working.values())
    },
    stop() {
      stopping.abort(new Error('the service is stopping'))
    },
  }
}
