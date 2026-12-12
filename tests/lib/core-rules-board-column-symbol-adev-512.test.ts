// @vitest-environment node
/**
 * ADEV-512: which symbol leads a board column's header is astrid-core's rule
 * (`astrid_rules::board::board_column_symbol`, the door's `boardColumnSymbol`, register row DS41).
 * Web asks it, and keeps its table only as the fail-safe for a page drawn before the browser door
 * has loaded. The fixture is packages/astrid-rules/fixtures/board-column-symbol.json, generated in
 * core; both paths must answer it, so the server's render and the browser's first render agree.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { coreRulesDoor } from '@/lib/core-rules/agent-connections'
import { loadBrowserCoreRules, resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import {
  boardColumnSymbol,
  boardColumnSymbolFallback,
  setBoardColumnSymbolCore,
} from '@/lib/board-column-symbol'

interface Case {
  name: string
  request: { kind: string; id: string; columnKind: 'inbox' | 'status' | 'done'; name?: string }
  answer: { ok: true; value: string | null }
}

const fixture = JSON.parse(
  readFileSync(join(process.cwd(), 'packages/astrid-rules/fixtures/board-column-symbol.json'), 'utf8'),
) as { cases: Case[] }

glue.initSync({ module: readFileSync(join(process.cwd(), 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')) })

const ask = (runJson: (r: string) => string, c: Case) =>
  JSON.parse(runJson(JSON.stringify({ kind: 'boardColumnSymbol', id: c.request.id, columnKind: c.request.columnKind, name: c.request.name })))

afterEach(() => {
  setBoardColumnSymbolCore(null)
  resetBrowserCoreRulesForTests()
})

describe('both committed builds answer the fixture themselves, with no fallback (ADEV-512)', () => {
  it('the browser build advertises boardColumnSymbol', () => {
    expect(glue.kinds()).toContain('boardColumnSymbol')
  })

  it.each(fixture.cases.map((c) => [c.name, c] as const))('the Node build answers %s', (_name, c) => {
    const node = coreRulesDoor('boardColumnSymbol')
    expect(node).not.toBeNull()
    expect(ask(node!, c)).toEqual(c.answer)
  })

  it.each(fixture.cases.map((c) => [c.name, c] as const))('the browser build answers %s', (_name, c) => {
    expect(ask(glue.runJson, c)).toEqual(c.answer)
  })

  it('once the browser door loads, the wrapper asks it', async () => {
    const runJson = vi.fn((request: string) => glue.runJson(request))
    const door = await loadBrowserCoreRules({
      enabled: true,
      load: async () => ({ default: async () => undefined, runJson, kinds: () => glue.kinds() }),
    })
    expect(door).not.toBeNull()
    const c = fixture.cases[0]
    expect(boardColumnSymbol({ id: c.request.id, kind: c.request.columnKind, name: c.request.name })).toBe(c.answer.value)
    expect(runJson).toHaveBeenCalledWith(expect.stringContaining('"boardColumnSymbol"'))
  })
})

describe('boardColumnSymbol is asked of astrid-core (ADEV-512)', () => {
  it('has fixture cases to replay', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(8)
  })

  it.each(fixture.cases.map((c) => [c.name, c] as const))('core answers %s as recorded', (_name, c) => {
    const asked = vi.fn((request: string) => glue.runJson(request))
    setBoardColumnSymbolCore(asked)
    const column = { id: c.request.id, kind: c.request.columnKind, name: c.request.name }
    expect(boardColumnSymbol(column)).toBe(c.answer.value)
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it.each(fixture.cases.map((c) => [c.name, c] as const))('the fallback answers %s the same way', (_name, c) => {
    const column = { id: c.request.id, kind: c.request.columnKind, name: c.request.name }
    expect(boardColumnSymbolFallback(column)).toBe(c.answer.value)
  })

  it('returns what the core answers, not its own table', () => {
    const asked: unknown[] = []
    setBoardColumnSymbolCore((request) => {
      asked.push(JSON.parse(request))
      return JSON.stringify({ ok: true, value: 'waiting' })
    })
    expect(boardColumnSymbol({ id: 'ready', kind: 'status', name: 'Ready' })).toBe('waiting')
    expect(asked).toEqual([{ kind: 'boardColumnSymbol', id: 'ready', columnKind: 'status', name: 'Ready' }])
  })

  it('a rename is asked again: the name is part of the cache key (ADEV-818)', () => {
    const asked = vi.fn((request: string) => glue.runJson(request))
    setBoardColumnSymbolCore(asked)
    expect(boardColumnSymbol({ id: 'c1', kind: 'status', name: 'Backlog' })).toBeNull()
    expect(boardColumnSymbol({ id: 'c1', kind: 'status', name: 'QA' })).toBe('testing')
    expect(asked).toHaveBeenCalledTimes(2)
  })

  it('the fixture carries the testing cases (ADEV-818)', () => {
    expect(fixture.cases.map((c) => c.name)).toEqual(
      expect.arrayContaining(['testing/by-name', 'testing/a-then-b', 'testing/by-role', 'custom/other-name-has-none', 'ready/name-does-not-matter']),
    )
  })

  it('falls back to its table when no door can answer', () => {
    setBoardColumnSymbolCore(null)
    expect(boardColumnSymbol({ id: 'doing', kind: 'status' })).toBe('doing')
  })

  it('falls back when the core refuses or answers something that is not a symbol', () => {
    setBoardColumnSymbolCore(() => JSON.stringify({ ok: false, error: { kind: 'unknown variant' } }))
    expect(boardColumnSymbol({ id: 'virtual-inbox', kind: 'inbox' })).toBe('ideas')
    setBoardColumnSymbolCore(() => JSON.stringify({ ok: true, value: 'sparkles' }))
    expect(boardColumnSymbol({ id: 'virtual-done', kind: 'done' })).toBe('done')
    setBoardColumnSymbolCore(() => {
      throw new Error('trap')
    })
    expect(boardColumnSymbol({ id: 'my-column', kind: 'status' })).toBeNull()
  })
})
