/**
 * ADEV-705 — bulk selection is astrid-core's `selection` and `selectionPlan` rules (ADEV-696),
 * core-first: packages/astrid-rules/fixtures/selection.json is generated in astrid-core and vendored
 * at the pinned revision. Every case is replayed through lib/selection.ts, with the vendored build
 * installed as the browser door, so web cannot drift from the contract iOS asks too.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { planSelection } from '@/lib/bulk-selection-actions'
import { stepSelection, type SelectionState } from '@/lib/selection'

const PACKAGE_DIR = path.join(process.cwd(), 'packages', 'astrid-rules')
const core = loadCoreRulesFrom(PACKAGE_DIR)

interface Case {
  name: string
  request: Record<string, any>
  answer: { ok: true; value: unknown }
}
const fixture = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'fixtures', 'selection.json'), 'utf8')) as { cases: Case[] }
const steps = fixture.cases.filter(c => c.request.kind === 'selection')
const plans = fixture.cases.filter(c => c.request.kind === 'selectionPlan')

describe('ADEV-705 selection asks astrid-core (selection.json)', () => {
  beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'selection' || kind === 'selectionPlan' }))
  afterEach(() => resetBrowserCoreRulesForTests())

  it('reads the fixture, so it cannot pass by matching nothing', () => {
    expect(steps.length).toBeGreaterThanOrEqual(20)
    expect(plans.length).toBeGreaterThanOrEqual(5)
  })

  for (const c of steps) {
    it(c.name, () => {
      expect(stepSelection(c.request.selection, c.request.gesture, c.request.displayed, c.request.visible)).toEqual(c.answer.value)
    })
  }

  for (const c of plans) {
    it(c.name, () => {
      expect(planSelection(c.request.action, c.request.targets)).toEqual(c.answer.value)
    })
  }
})

describe('ADEV-705 selection without an answer', () => {
  const selection: SelectionState = { ids: ['a'], anchor: 'a', focus: 'a' }

  afterEach(() => resetBrowserCoreRulesForTests())

  it('leaves the selection alone before the browser door has loaded', () => {
    resetBrowserCoreRulesForTests(null)
    expect(stepSelection(selection, { kind: 'extend', id: 'c' }, ['a', 'b', 'c'])).toBeNull()
    expect(planSelection({ kind: 'complete' }, [{ id: 'a' }])).toBeNull()
  })

  it('leaves the selection alone when the build predates the rule', () => {
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: () => false })
    expect(stepSelection(selection, { kind: 'extend', id: 'c' }, ['a', 'b', 'c'])).toBeNull()
  })

  it('leaves the selection alone when core answers with an error', () => {
    resetBrowserCoreRulesForTests({
      runJson: () => JSON.stringify({ ok: false, error: { code: 'x', kind: 'x', message: 'x' } }),
      answers: () => true,
    })
    expect(stepSelection(selection, { kind: 'extend', id: 'c' }, ['a', 'b', 'c'])).toBeNull()
  })
})
