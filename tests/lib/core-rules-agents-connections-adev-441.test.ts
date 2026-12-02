/**
 * ADEV-441 — Agents & Connections asks astrid-core. The section filing, the Connected rule, the
 * not-connected agents, the agent rows and their identities, and the connection catalog are
 * `astrid_rules::agent_connections` (core#156), core-first: packages/astrid-rules/fixtures/
 * agents-connections.json is generated in astrid-core and vendored at the pinned revision.
 *
 * Every case is replayed through web's wrapper — the function the page or the server calls, with
 * the vendored build installed as the browser door the way the app shell installs it — so web
 * cannot drift from the contract the native apps ask too.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BRAND } from '@/lib/brand/config'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import {
  askAgentIdentity,
  askAgentNotConnected,
  askAgentSection,
  resetAgentConnectionsNodeDoorForTests,
  type AgentMode,
  type CoreNotConnectedInput,
} from '@/lib/core-rules/agent-connections'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import {
  agentIdentity,
  agentRowStatus,
  agentRows,
  sectionForConnection,
} from '@/lib/connections/agent-row-connections'
import { connectionCatalog } from '@/lib/connections/catalog'
import type { V1Connection } from '@/lib/api-contracts/v1-ios-shapes'

const PACKAGE_DIR = path.join(process.cwd(), 'packages', 'astrid-rules')
const core = loadCoreRulesFrom(PACKAGE_DIR)

const KINDS = ['agentSection', 'agentRowStatus', 'agentNotConnected', 'agentRows', 'agentIdentity', 'connectionCatalog']

interface Case {
  name: string
  rule: string
  request: Record<string, unknown> & { kind: string }
  answer: { ok: true; value: unknown }
}
const fixture = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'fixtures', 'agents-connections.json'), 'utf8')) as {
  cases: Case[]
}
const casesOf = (rule: string) => fixture.cases.filter(c => c.rule === rule)

/** What the wrapper answers for one fixture case. */
function replay(c: Case): unknown {
  const r = c.request
  switch (c.rule) {
    case 'agentSection':
      // The wrapper reads the brand's agent domain; the fixture's is the default brand's.
      return r.agentDomain === BRAND.agentEmailDomain
        ? sectionForConnection({ kind: r.connectionKind as V1Connection['kind'], actsAs: (r.actsAs as string | null) ?? null })
        : askAgentSection(core.runJson, r as never)
    case 'agentRowStatus':
      return agentRowStatus({
        mode: r.mode as AgentMode,
        credentialConfigured: (r.credentialConfigured as boolean | undefined) ?? false,
        attached: ((r.attached as Array<{ status: V1Connection['status']; lastUsedAt?: string }> | undefined) ?? []).map(a => ({
          status: a.status,
          lastUsedAt: a.lastUsedAt ?? null,
        })),
        webhookActive: (r.webhookActive as boolean | undefined) ?? false,
        lastWorkedAt: (r.lastWorkedAt as string | undefined) ?? null,
        now: new Date(r.now as string),
      })
    case 'agentNotConnected':
      // lib/ai/assignable-agents.ts gathers these from the database and asks with the Node door.
      return askAgentNotConnected(core.runJson, {
        modes: r.modes as CoreNotConnectedInput['modes'],
        keyed: (r.keyed as string[] | undefined) ?? [],
        harness: (r.harness as string[] | undefined) ?? [],
        activeActsAs: (r.activeActsAs as string[] | undefined) ?? [],
        lastWorkedAt: (r.lastWorkedAt as Record<string, string> | undefined) ?? {},
        now: r.now as string,
      })
    case 'agentRows':
      return agentRows()
    case 'agentIdentity': {
      const row = agentRows().find(candidate => candidate.key === r.rowKey)
      return row ? agentIdentity(row, r.mode as AgentMode) : askAgentIdentity(core.runJson, r.rowKey as string, r.mode as AgentMode)
    }
    case 'connectionCatalog':
      if (r.app !== BRAND.appName || r.agentDomain !== BRAND.agentEmailDomain) throw new Error('fixture brand is not the test brand')
      // Snippets are rendered by web; the rest of each entry is core's data, unchanged.
      return connectionCatalog().map(({ snippet: _snippet, ...entry }) => entry)
    default:
      throw new Error(`no wrapper for ${c.rule}`)
  }
}

function expected(c: Case): unknown {
  if (c.rule !== 'connectionCatalog') return c.answer.value
  return (c.answer.value as Array<Record<string, unknown>>).map(({ snippet: _snippet, ...entry }) => entry)
}

describe('ADEV-441 Agents & Connections asks astrid-core (agents-connections.json)', () => {
  beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => KINDS.includes(kind) }))
  afterEach(() => resetBrowserCoreRulesForTests())

  it('reads the fixture, so it cannot pass by matching nothing', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(30)
    for (const kind of KINDS) expect(casesOf(kind).length, kind).toBeGreaterThan(0)
  })

  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(replay(c)).toEqual(expected(c))
    })
  }

  it('renders every catalog snippet descriptor to the text the tool is given', () => {
    const descriptors = new Map(
      (casesOf('connectionCatalog')[0].answer.value as Array<{ id: string; snippet: { kind: string; text?: string } }>).map(e => [
        e.id,
        e.snippet,
      ])
    )
    const origin = 'https://astrid.example'
    for (const entry of connectionCatalog()) {
      const descriptor = descriptors.get(entry.id)!
      const text = entry.snippet({ origin, mailbox: 'codex' })
      if (descriptor.kind === 'template')
        expect(text, entry.id).toBe(descriptor.text!.split('{origin}').join(origin).split('{mailbox}').join('codex'))
      else if (descriptor.kind === 'literal') expect(text, entry.id).toBe(descriptor.text)
      else expect(text, entry.id).toContain(origin)
    }
  })
})

describe('ADEV-441 without an answer from core', () => {
  beforeEach(() => {
    resetBrowserCoreRulesForTests(null)
    resetAgentConnectionsNodeDoorForTests(null)
  })
  afterEach(() => {
    resetBrowserCoreRulesForTests()
    resetAgentConnectionsNodeDoorForTests()
  })

  it('draws no rows and no catalog before the browser door has loaded', () => {
    expect(agentRows()).toEqual([])
    expect(connectionCatalog()).toEqual([])
  })

  it('still lists a connection exactly once, under "Can access Astrid"', () => {
    expect(sectionForConnection({ kind: 'accessToken', actsAs: `claude@${BRAND.agentEmailDomain}` })).toEqual({
      section: 'access-astrid',
    })
  })

  it('calls no row connected it cannot vouch for', () => {
    expect(
      agentRowStatus({ mode: 'api', credentialConfigured: true, attached: [], webhookActive: false })
    ).toEqual({ connected: false, statusKey: 'agents.status.not_connected', lastSeen: null })
  })

  it('answers from the Node package when this is Node and the browser door is absent', () => {
    resetAgentConnectionsNodeDoorForTests()
    expect(agentRows().map(row => row.key)).toEqual(['claude', 'codex', 'muse', 'copilot', 'gemini'])
  })
})
