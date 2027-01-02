/**
 * ADEV-1707 — when the "Filtered" line shows, what it says and what Clear does are astrid-core's
 * `filteredLine` rule (ADEV-1706): packages/astrid-rules/fixtures/filtered-line.json is generated there
 * and vendored at the pinned revision. Every case is replayed through the browser build, and every
 * key it answers with has words in each language.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import {
  askFilteredLine, askFilteredLineHidden, filteredLineWords,
  type FilteredLineAnswer, type FilteredView, type HiddenLineAnswer, type ViewFilters,
} from '@/lib/filtered-line'
import { setProjectViewCore } from '@/lib/project-view'

const root = process.cwd()
glue.initSync({ module: readFileSync(join(root, 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')) })

interface Case { name: string; request: { kind: string }; answer: { ok: boolean; value: FilteredLineAnswer | null } }
const { cases } = JSON.parse(readFileSync(join(root, 'packages/astrid-rules/fixtures/filtered-line.json'), 'utf8')) as { cases: Case[] }
const ruleCases = cases.filter(c => c.request.kind === 'filteredLine')
const shown = ruleCases.flatMap(c => (c.answer.value ? [[c.name, c.answer.value] as const] : []))

const CATALOG = join(root, 'lib/i18n/core-strings/web')
const catalog = (file: string) => {
  const words = JSON.parse(readFileSync(join(CATALOG, file), 'utf8')) as Record<string, string>
  return (key: string) => words[key.replaceAll('.', '_')] ?? null
}

describe('ADEV-1707 the "Filtered" line is astrid-core\'s (filtered-line.json)', () => {
  it('has cases that show the line and cases that do not', () => {
    expect(shown.length).toBeGreaterThan(5)
    expect(ruleCases.length).toBeGreaterThan(shown.length)
  })

  it.each(ruleCases.map(c => [c.name, c] as const))('%s', (_name, c) => {
    expect(JSON.parse(glue.runJson(JSON.stringify(c.request)))).toEqual(c.answer)
  })

  it.each(readdirSync(CATALOG).filter(file => file.endsWith('.json')))('has words for every answer, with nothing left to fill in: %s', file => {
    for (const [name, answer] of shown) {
      const words = filteredLineWords(answer, catalog(file))
      expect(words, name).not.toBeNull()
      expect(JSON.stringify(words), name).not.toMatch(/\{\w+\}|undefined/)
    }
  })
})

describe('ADEV-1753 when a hidden line comes back is astrid-core\'s (filteredLineHidden)', () => {
  beforeAll(() => setProjectViewCore(glue.runJson))
  afterAll(() => setProjectViewCore(null))

  type HiddenRequest = { list: FilteredView; live?: ViewFilters; hidden: string[] }
  const hiddenCases = cases.filter(c => c.request.kind === 'filteredLineHidden')

  it('has cases that stay hidden and cases that return', () => {
    const answers = hiddenCases.map(c => (c.answer.value as unknown as HiddenLineAnswer).hidden)
    expect(new Set(answers)).toEqual(new Set([true, false]))
  })

  it.each(hiddenCases.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const { list, live, hidden } = c.request as unknown as HiddenRequest
    expect(askFilteredLineHidden({ list, live: live ?? undefined }, hidden)).toEqual(c.answer.value)
  })
})

describe('ADEV-1707 the line in words', () => {
  beforeAll(() => setProjectViewCore(glue.runJson))
  afterAll(() => setProjectViewCore(null))

  const english = catalog('en.json')
  const line = (filters: Record<string, string>, view: 'list' | 'board' = 'list') => {
    const answer = askFilteredLine({ list: { id: 'l1', ...filters }, view, lists: [], customStates: null })
    return answer && filteredLineWords(answer, english)
  }

  it('names one filter, both of two, and the first of more', () => {
    expect(line({ filterPriority: '2' })?.text).toBe('High priority')
    expect(line({ filterPriority: '2', filterAssignee: 'current_user' })?.text).toBe('Assigned to me, High priority')
    expect(line({ filterPriority: '2', filterAssignee: 'current_user', filterRepeating: 'daily' })?.text).toMatch(/ \+ 2 more$/)
  })

  it('tells a screen reader filters are on', () => {
    expect(line({ filterPriority: '2' })?.sentence).toBe('Filters are on: High priority.')
  })

  it('says nothing of Show Tasks on a board, which ignores it', () => {
    expect(line({ filterCompletion: 'incomplete' })).not.toBeNull()
    expect(line({ filterCompletion: 'incomplete' }, 'board')).toBeNull()
  })

  it('is no line while a word has not loaded, rather than a key', () => {
    const answer = askFilteredLine({ list: { id: 'l1', filterPriority: '2' }, view: 'list', lists: [], customStates: null })
    expect(filteredLineWords(answer!, () => null)).toBeNull()
  })
})
