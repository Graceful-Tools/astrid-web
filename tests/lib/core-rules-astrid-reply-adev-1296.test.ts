// @vitest-environment node
/**
 * ADEV-1296: whether a chat message is Astrid's to answer is astrid-core's `astridReply` rule.
 * packages/astrid-rules/fixtures/astrid-reply.json is generated in astrid-core and vendored at the
 * pinned revision; every case is replayed through the BROWSER build, the one web's chat asks.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { astridReply, type AstridReplyContext } from '@/lib/astrid-reply'
import { BRAND } from '@/lib/brand/config'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'

const PACKAGE_DIR = path.join(process.cwd(), 'packages', 'astrid-rules')
glue.initSync({ module: readFileSync(path.join(PACKAGE_DIR, 'web', 'astrid_rules_wasm_bg.wasm')) })

interface Case {
  name: string
  request: { kind: 'astridReply'; content: string; listId?: string; onDeviceChosen?: boolean; onDeviceAvailable?: boolean } & AstridReplyContext
  answer: { ok: true; value: { responder: string; prompt: string } }
}
const { cases } = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'fixtures', 'astrid-reply.json'), 'utf8')) as { cases: Case[] }
/** What web can ask: it never offers an on-device model. */
const webCases = cases.filter(({ request }) => !request.onDeviceAvailable && !request.onDeviceChosen)

beforeEach(() => {
  const kinds = glue.kinds()
  resetBrowserCoreRulesForTests({ runJson: glue.runJson, answers: kind => kinds.includes(kind) })
})
afterEach(() => resetBrowserCoreRulesForTests())

describe('ADEV-1296: astrid-reply.json through the browser build', () => {
  it('reads the fixture, so it cannot pass by matching nothing', () => {
    expect(cases.length).toBeGreaterThanOrEqual(18)
    expect(webCases.length).toBeGreaterThanOrEqual(13)
    // ADEV-1561: who is in the list, and what was said just before.
    expect(webCases.some(({ request }) => request.list)).toBe(true)
    expect(webCases.some(({ request }) => request.previous)).toBe(true)
  })

  it.each(cases.map(c => [c.name, c] as const))('core: %s', (_name, { request, answer }) => {
    expect(JSON.parse(glue.runJson(JSON.stringify(request)))).toEqual(answer)
  })

  it.each(webCases.map(c => [c.name, c] as const))('web: %s', (_name, { request, answer }) => {
    const { list, previous } = request
    expect(astridReply(request.content, request.listId ?? null, { list, previous })).toEqual(answer.value)
  })
})

describe('ADEV-1296: what web adds to the rule', () => {
  it("knows a white-label brand's assistant by its own name", () => {
    const brand = BRAND as { agentIdentityName: string }
    const own = brand.agentIdentityName
    brand.agentIdentityName = 'Juno'
    try {
      expect(astridReply('@[Juno](j1) what is due?', 'list-1')).toEqual({ responder: 'server', prompt: 'what is due?' })
      expect(astridReply('@[Juniper](j2) hello', 'list-1')?.responder).toBe('nobody')
    } finally {
      brand.agentIdentityName = own
    }
  })

  it('answers null, not "nobody", when the core cannot say', () => {
    resetBrowserCoreRulesForTests()
    expect(astridReply('what is due?', null)).toBeNull()
  })
})
