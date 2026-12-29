/**
 * Astrid's side of the Messages runner lifecycle, in memory (ADEV-1474). It speaks HTTP to both
 * runners. ./server-cases.ts holds it and the real claim code (lib/chat-computer.ts) to the same
 * rules, so a runner that passes here meets the same answers in production.
 */

import type { Action, Door, ServerUnderTest } from './server-cases'

const LEASE_MS = 60_000
const SERVICE_MAX_MS = 10 * 60_000

interface Row {
  channelId: string
  token: string | null
  claimedAt: number
  leaseExpiresAt: number
  reply: string | null
}
export interface Call {
  action: Action
  by: string
  messageId: string
  status: number
}
/** `refuse` answers with that status and changes nothing. `lost` does the work, and the answer never arrives. */
type Fault = { action: Action; refuse: number } | { action: Action; lost: true }

export class FakeMessagesServer implements ServerUnderTest {
  readonly calls: Call[] = []
  /** Each is used once, by the first call it fits. */
  readonly faults: Fault[] = []
  /** Runs before a call is looked at, to change something at exactly that moment. */
  before: (call: { action: Action; messageId: string }) => void = () => {}
  private readonly rows = new Map<string, Row>()
  private made = 0

  async waiting(): Promise<string> {
    const messageId = `m${++this.made}`
    this.rows.set(messageId, { channelId: `c${this.made}`, token: null, claimedAt: 0, leaseExpiresAt: 0, reply: null })
    return messageId
  }

  async withdraw(messageId: string): Promise<void> {
    this.rows.delete(messageId)
  }

  async age(messageId: string, ms: number): Promise<void> {
    const row = this.rows.get(messageId)!
    row.claimedAt -= ms
    row.leaseExpiresAt -= ms
  }

  async replies(messageId: string): Promise<string[]> {
    const reply = this.rows.get(messageId)?.reply
    return reply ? [reply] : []
  }

  /** Whether a runner could claim it now. */
  isWaiting(messageId: string): boolean {
    const row = this.rows.get(messageId)
    return !!row && row.reply === null && row.leaseExpiresAt <= Date.now()
  }

  /** The calls of one kind that the server accepted. */
  accepted(action: Action): Call[] {
    return this.tried(action).filter(call => call.status < 300)
  }

  /** The calls of one kind, refused ones too. */
  tried(action: Action): Call[] {
    return this.calls.filter(call => call.action === action)
  }

  async act(
    door: Door,
    messageId: string,
    { action, claimToken, content }: { action: Action; by: string; claimToken?: string; content?: string },
  ): Promise<{ status: number; body: Record<string, any> }> {
    const row = this.rows.get(messageId)
    const now = Date.now()
    if (!row) return { status: 404, body: {} }
    const lost = { status: 409, body: {} }

    if (action === 'claim') {
      if (!this.isWaiting(messageId)) return lost
      row.token = `claim-${++this.made}`
      row.claimedAt = now
      row.leaseExpiresAt = now + LEASE_MS
      const claim = { claimToken: row.token, leaseExpiresAt: new Date(row.leaseExpiresAt).toISOString(), renewSeconds: 20 }
      if (door === 'computer') return { status: 200, body: claim }
      return {
        status: 200,
        body: {
          ...claim,
          accessToken: `person-${row.token}`,
          message: { id: messageId, channelId: row.channelId, listId: null, content: 'What is due today?' },
          person: { id: 'p1', name: 'Ana' },
          agent: { id: 'a1', name: 'Astrid' },
        },
      }
    }

    const mine = row.token === claimToken
    const held = mine && row.reply === null && (door === 'computer' || row.leaseExpiresAt > now)
    if (action === 'reply') {
      if (held) {
        row.reply = content ?? ''
        row.leaseExpiresAt = 0
        return { status: 201, body: { duplicate: false } }
      }
      return row.reply !== null && (mine || door === 'computer') ? { status: 200, body: { duplicate: true } } : lost
    }
    if (!held) return lost
    if (action === 'release') {
      row.token = null
      row.leaseExpiresAt = 0
      return { status: 200, body: {} }
    }
    row.leaseExpiresAt = Math.min(now + LEASE_MS, door === 'service' ? row.claimedAt + SERVICE_MAX_MS : Infinity)
    return { status: 200, body: { leaseExpiresAt: new Date(row.leaseExpiresAt).toISOString() } }
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const json = (status: number, answer: object) => new Response(JSON.stringify(answer), { status })

    if (pathname === '/api/v1/oauth/token') return json(200, { access_token: 'login', expires_in: 3600 })
    if (pathname === '/api/sse') {
      return new Response(new ReadableStream({
        start: controller => init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted'))),
      }))
    }
    const pending = () => [...this.rows]
      .filter(([messageId]) => this.isWaiting(messageId))
      .map(([messageId, { channelId }]) => ({ messageId, channelId, listId: null, content: 'What is due today?' }))
    if (pathname === '/api/v1/chat/computer') return json(200, { enabled: true, checkInSeconds: 45, pending: pending() })
    if (pathname === '/api/v1/chat/service') return json(200, { checkInSeconds: 5, pending: pending() })

    const [, door, messageId] = /^\/api\/v1\/chat\/(computer|service)\/requests\/([^/]+)$/.exec(pathname) ?? []
    if (!door) return json(404, {})
    const action = body.action as Action
    this.before({ action, messageId })
    const by = String(body.computerId ?? body.workerId)
    const index = this.faults.findIndex(fault => fault.action === action)
    const fault = index < 0 ? undefined : this.faults.splice(index, 1)[0]
    const answer = fault && 'refuse' in fault
      ? { status: fault.refuse, body: {} }
      : await this.act(door as Door, messageId, { ...body, by })
    this.calls.push({ action, by, messageId, status: answer.status })
    if (fault && 'lost' in fault) throw new TypeError('fetch failed')
    return json(answer.status, answer.body)
  }) as typeof fetch
}
