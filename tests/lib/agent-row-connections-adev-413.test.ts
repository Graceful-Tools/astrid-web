/**
 * ADEV-413: Agents & Connections shows every connection exactly once.
 *
 * `sectionForConnection` is the single placement rule: a connection that works
 * as an agent is filed on that agent's row, the webhook server is something
 * Astrid calls out to, and the rest work as the user.
 */

import { describe, it, expect } from 'vitest'
import { BRAND } from '@/lib/brand/config'
import type { V1Connection } from '@/lib/api-contracts/v1-ios-shapes'
import { agentRowKeyForConnection } from '@/components/agent-hub'
import {
  CUSTOM_AGENTS_ROW_KEY,
  agentRowStatus,
  sectionForConnection,
} from '@/lib/connections/agent-row-connections'

const ROWS = [
  { key: 'claude', mailboxes: ['claude'] },
  { key: 'codex', mailboxes: ['codex', 'openai'] },
]

function connection(over: Partial<V1Connection>): V1Connection {
  return {
    id: 'c1',
    kind: 'accessToken',
    category: 'token',
    owner: null,
    name: 'A connection',
    actsAs: null,
    scopes: ['*'],
    createdAt: '2026-11-01T00:00:00.000Z',
    lastUsedAt: null,
    expiresAt: null,
    status: 'active',
    revocable: true,
    manageIn: 'connections',
    ...over,
  }
}

const agent = (mailbox: string) => `${mailbox}@${BRAND.agentEmailDomain}`

describe('sectionForConnection (ADEV-413)', () => {
  it('files a connection that works as an agent on that agent\'s row, either of its mailboxes', () => {
    expect(sectionForConnection(connection({ actsAs: agent('claude') }), ROWS)).toEqual({ section: 'agent', rowKey: 'claude' })
    expect(sectionForConnection(connection({ actsAs: agent('openai') }), ROWS)).toEqual({ section: 'agent', rowKey: 'codex' })
  })

  it('files a connection that works as the user under "Can access Astrid"', () => {
    expect(sectionForConnection(connection({ actsAs: null }), ROWS)).toEqual({ section: 'access-astrid' })
    expect(sectionForConnection(connection({ actsAs: 'jon@example.com' }), ROWS)).toEqual({ section: 'access-astrid' })
  })

  it('does not mistake a person whose address starts with an agent name for that agent', () => {
    expect(sectionForConnection(connection({ actsAs: 'claude@gmail.com' }), ROWS)).toEqual({ section: 'access-astrid' })
  })

  it('files a Custom Agent on the Custom Agents row and the webhook server under "Astrid can access"', () => {
    expect(sectionForConnection(connection({ kind: 'customAgent', actsAs: 'nightly.oc@example.test' }), ROWS)).toEqual({
      section: 'agent',
      rowKey: CUSTOM_AGENTS_ROW_KEY,
    })
    expect(sectionForConnection(connection({ kind: 'webhook', id: 'webhook' }), ROWS)).toEqual({ section: 'astrid-accesses' })
  })

  it('places every connection in exactly one section of the real agent rows', () => {
    const fixture = [
      connection({ id: 'a', actsAs: agent('claude') }),
      connection({ id: 'b', actsAs: agent('codex') }),
      connection({ id: 'c', actsAs: agent('openai') }),
      connection({ id: 'd', actsAs: null }),
      connection({ id: 'e', kind: 'customAgent', actsAs: 'x.oc@example.test' }),
      connection({ id: 'f', kind: 'webhook' }),
    ]
    const rows = fixture.map(c => agentRowKeyForConnection(c))
    expect(rows).toEqual(['claude', 'codex', 'codex', null, CUSTOM_AGENTS_ROW_KEY, null])
  })
})

describe('agentRowStatus (ADEV-413)', () => {
  const attached = [
    connection({ lastUsedAt: '2026-11-20T00:00:00.000Z' }),
    connection({ id: 'c2', lastUsedAt: '2026-11-25T00:00:00.000Z' }),
  ]

  it('is Not connected when the agent is off, whatever else is stored', () => {
    expect(agentRowStatus({ mode: 'off', credentialConfigured: true, attached, webhookActive: true }).connected).toBe(false)
  })

  it('is connected in "Astrid runs it" only with the provider credential', () => {
    expect(agentRowStatus({ mode: 'api', credentialConfigured: false, attached: [], webhookActive: false }).connected).toBe(false)
    expect(agentRowStatus({ mode: 'api', credentialConfigured: true, attached: [], webhookActive: false }).connected).toBe(true)
  })

  it('is connected in "I run it" only with a live connection that works as the agent', () => {
    expect(agentRowStatus({ mode: 'polling', credentialConfigured: false, attached: [], webhookActive: false }).connected).toBe(false)
    expect(
      agentRowStatus({
        mode: 'polling',
        credentialConfigured: false,
        attached: [connection({ status: 'disabled' })],
        webhookActive: false,
      }).connected
    ).toBe(false)
    expect(agentRowStatus({ mode: 'polling', credentialConfigured: false, attached, webhookActive: false }).connected).toBe(true)
  })

  it('needs the webhook server for webhook mode', () => {
    expect(agentRowStatus({ mode: 'webhook', credentialConfigured: false, attached, webhookActive: false }).connected).toBe(false)
    expect(agentRowStatus({ mode: 'webhook', credentialConfigured: false, attached: [], webhookActive: true }).connected).toBe(true)
  })

  it('reports the latest use among the row\'s connections as last seen', () => {
    expect(agentRowStatus({ mode: 'polling', credentialConfigured: false, attached, webhookActive: false }).lastSeen).toBe(
      '2026-11-25T00:00:00.000Z'
    )
    expect(agentRowStatus({ mode: 'polling', credentialConfigured: false, attached: [], webhookActive: false }).lastSeen).toBeNull()
  })
})
