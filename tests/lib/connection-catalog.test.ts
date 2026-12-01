import { describe, expect, it } from 'vitest'

import {
  connectionCatalog,
  connectionEntry,
  connectionForLoopTab,
  connectionForPreset,
  connectionDirectLink,
  connectionForAgent,
  enabledConnectionCatalog,
  searchConnectionCatalog,
} from '@/lib/connections/catalog'
import { INTEGRATION_METHODS } from '@/lib/integration-registry'
import { OAUTH_REDIRECT_PRESETS, oauthClientPreset } from '@/lib/oauth/oauth-client-presets'

describe('connection catalog (ADEV-412)', () => {
  it('gives every entry at most three steps, the last of them the test', () => {
    for (const entry of connectionCatalog()) {
      expect(entry.steps.length, `${entry.id} steps`).toBeGreaterThan(0)
      expect(entry.steps.length, `${entry.id} steps`).toBeLessThanOrEqual(3)
      expect(entry.steps.at(-1)?.kind, `${entry.id} last step`).toBe('test')
      expect(entry.steps.filter((s) => s.kind === 'test'), `${entry.id} tests`).toHaveLength(1)
    }
  })

  it('has unique ids and a snippet for every entry', () => {
    const ids = connectionCatalog().map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const entry of connectionCatalog()) {
      expect(entry.snippet({ origin: 'https://example.test' }).length, entry.id).toBeGreaterThan(0)
    }
  })

  it('mints a credential only for access-key entries', () => {
    for (const entry of connectionCatalog()) {
      expect(Boolean(entry.credential), entry.id).toBe(entry.method === 'access-key')
    }
  })

  it('has exactly one entry for every tool the three old catalogs covered', () => {
    // integration-registry: rest-api, custom agents, ChatGPT Actions, SDK.
    // harness tabs: claude-code, copilot, codex, muse, github, gemini, cursor.
    // presets: githubActions, webhookServer, and the VS Code Copilot redirects.
    const expected = [
      'claude-code', 'copilot', 'codex', 'muse', 'gemini-cli', 'cursor', 'github-actions',
      'webhook-server', 'chatgpt-actions', 'custom-agent', 'rest-api', 'astrid-sdk',
    ]
    const inbound = connectionCatalog().filter((e) => e.direction === 'inbound')
    expect(inbound.map((e) => e.id).sort()).toEqual([...expected].sort())
    for (const tab of ['claude-code', 'copilot', 'codex', 'muse', 'github', 'gemini', 'cursor']) {
      expect(connectionCatalog().filter((e) => e.loopTab === tab), tab).toHaveLength(1)
    }
  })

  it('makes GitHub Actions one entry that produces one kind of credential', () => {
    const entries = connectionCatalog().filter((e) => /github actions/i.test(e.name))
    expect(entries).toHaveLength(1)
    expect(entries[0].method).toBe('access-key')
    expect(entries[0].credential).toEqual({ kind: 'oauth-client', preset: 'githubActions' })
    expect(connectionForLoopTab('github')).toBe(entries[0])
    expect(connectionForPreset('githubActions')).toBe(entries[0])
    expect(entries[0].snippet({ origin: 'https://example.test', mailbox: 'claude' })).toContain('ASTRID_CLIENT_ID')
  })

  // ADEV-512: core's re-pin ships the Actions gate as a `template` with `{mailbox}` in it.
  it('fills every placeholder in a copied template, the mailbox included', () => {
    const entry = connectionEntry('github-actions')!
    const copilot = entry.snippet({ origin: 'https://example.test', mailbox: 'copilot' })
    expect(copilot).not.toMatch(/\{(mailbox|origin)\}/)
    expect(copilot).toContain('--agent copilot')
    expect(copilot).toContain('ASTRID_API_URL: https://example.test')
    expect(entry.snippet({ origin: 'https://example.test' })).toContain('--agent claude')
    for (const e of connectionCatalog()) {
      expect(e.snippet({ origin: 'https://example.test', mailbox: 'claude' }), e.id).not.toMatch(/\{(mailbox|origin)\}/)
    }
  })

  it('feeds the old catalogs instead of repeating them', () => {
    expect(oauthClientPreset('githubActions', 'claude').name).toContain(connectionEntry('github-actions')!.name)
    expect(OAUTH_REDIRECT_PRESETS.vscodeCopilot).toEqual(connectionEntry('copilot')!.redirectUris)
    for (const method of INTEGRATION_METHODS.filter((m) => m.id !== 'mcp')) {
      const entry = connectionCatalog().find((e) => e.name === method.name)
      expect(entry?.discovery?.tagline, method.id).toBe(method.tagline)
    }
  })

  it('filters the picker by direction and by what the user types (ADEV-416)', () => {
    expect(searchConnectionCatalog('inbound', '').every((e) => e.direction === 'inbound')).toBe(true)
    expect(searchConnectionCatalog('outbound', '').map((e) => e.id)).toContain('github')
    expect(searchConnectionCatalog('inbound', 'CURSOR').map((e) => e.id)).toEqual(['cursor'])
    expect(searchConnectionCatalog('inbound', 'zzz-nothing')).toEqual([])
    // A script, a server, a custom agent or your own app are behind "Something else", not in the flat list.
    expect(searchConnectionCatalog('inbound', '').map((e) => e.id)).not.toContain('webhook-server')
    expect(searchConnectionCatalog('inbound', '', { somethingElse: true }).map((e) => e.id)).toEqual(
      expect.arrayContaining(['webhook-server', 'rest-api'])
    )
  })

  it('gives every tool a stable direct link and every agent its sign-in entry (ADEV-416)', () => {
    expect(connectionDirectLink('claude-code')).toBe('/settings/agents-connections?connect=claude-code')
    expect(connectionForAgent('claude')?.id).toBe('claude-code')
    expect(connectionForAgent('gemini')?.id).toBe('gemini-cli')
    expect(connectionForAgent('nobody')).toBeUndefined()
  })

  it('names the service every provider-key entry stores its key under', () => {
    for (const entry of connectionCatalog().filter((e) => e.method === 'provider-key')) {
      expect(entry.service, entry.id).toBeTruthy()
    }
  })

  it('drops entries whose capability this deployment has off', () => {
    const enabled = enabledConnectionCatalog().map((e) => e.id)
    expect(enabled.length).toBeGreaterThan(0)
    expect(enabled.length).toBeLessThanOrEqual(connectionCatalog().length)
  })
})
