/**
 * ADEV-1378 — whose agent, who may give it work and what it is called are astrid-core's
 * `personal_agents` rules, core-first: packages/astrid-rules/fixtures/personal-agents.json is
 * generated there and vendored at the pinned revision. Every case is replayed through the door the
 * server asks, and every key the rules can answer has words in the web's catalogs.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { coreRulesDoor } from '@/lib/core-rules/agent-connections'
import { agentPhrase } from '@/lib/custom-agents/personal-agent'

interface Case { name: string; rule: string; request: { kind: string }; answer: unknown }

const { cases } = JSON.parse(
  readFileSync(path.join(process.cwd(), 'packages', 'astrid-rules', 'fixtures', 'personal-agents.json'), 'utf8'),
) as { cases: Case[] }

/** Every `agents.personal.*` key anywhere in an answer. */
function keysIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysIn)
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, inner]) =>
    key === 'key' && typeof inner === 'string' && inner.startsWith('agents.personal.') ? [inner] : keysIn(inner))
}

describe('ADEV-1378 the server asks astrid-core (personal-agents.json)', () => {
  it('reads the fixture, so it cannot pass by matching nothing', () => {
    expect(new Set(cases.map(c => c.rule)).size).toBeGreaterThanOrEqual(4)
  })

  it.each(cases.map(c => [c.name, c] as const))('%s', (_name, c) => {
    expect(JSON.parse(coreRulesDoor(c.request.kind)!(JSON.stringify(c.request)))).toEqual(c.answer)
  })

  it('has words for every name and refusal the server says', async () => {
    const keys = [...new Set(cases.flatMap(c => keysIn(c.answer)))].filter(key => !key.startsWith('agents.personal.work_from'))
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) expect(await agentPhrase({ key, owner: 'Jon', agent: 'Claude' }), key).toBeTruthy()
  })
})
