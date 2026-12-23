/**
 * ADEV-1089 — a task row's swipe is astrid-core's `rowSwipe` rule (ADEV-1100), core-first:
 * packages/astrid-rules/fixtures/row-swipe.json is generated in astrid-core and vendored at the
 * pinned revision. Every case is replayed through lib/row-swipe.ts with the vendored build installed
 * as the browser door, so web cannot drift from what iOS asks too. The gesture distances are core's
 * `gesture.*` tokens.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { GESTURE } from '@/lib/design/gesture-tokens'
import { askRowSwipe } from '@/lib/row-swipe'

const PACKAGE_DIR = path.join(process.cwd(), 'packages', 'astrid-rules')
const core = loadCoreRulesFrom(PACKAGE_DIR)

interface Case {
  name: string
  request: { kind: 'rowSwipe'; row: { id: string; canEdit?: boolean; found?: boolean }; surface?: 'list' | 'board' }
  answer: { ok: true; value: unknown }
}
const fixture = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'fixtures', 'row-swipe.json'), 'utf8')) as { cases: Case[] }

describe('ADEV-1089 a task row swipe asks astrid-core (row-swipe.json)', () => {
  beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'rowSwipe' }))
  afterEach(() => resetBrowserCoreRulesForTests())

  it('reads the fixture, so it cannot pass by matching nothing', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(5)
  })

  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(askRowSwipe(c.request.row, c.request.surface)).toEqual(c.answer.value)
    })
  }

  it('offers a list row one trailing destructive Delete that a full swipe performs, and no leading action', () => {
    expect(askRowSwipe({ id: 'a', canEdit: true }, 'list')).toEqual({
      leading: [],
      trailing: [{ action: 'delete', tone: 'destructive', fullSwipePerforms: true, labelKey: 'actions.delete' }],
    })
  })

  it('offers a viewer who cannot edit, and a board card, nothing', () => {
    expect(askRowSwipe({ id: 'a', canEdit: false }, 'list')).toEqual({ leading: [], trailing: [] })
    expect(askRowSwipe({ id: 'a', canEdit: true }, 'board')).toEqual({ leading: [], trailing: [] })
  })

  it('takes its distances from core’s gesture tokens (20, 80, 200)', () => {
    expect([GESTURE.swipeMinDistance, GESTURE.swipeCommitDistance, GESTURE.swipeCommitPredicted]).toEqual([20, 80, 200])
  })
})

describe('ADEV-1089 a row swipe without an answer', () => {
  afterEach(() => resetBrowserCoreRulesForTests())

  it('is null before the door has loaded, so the row does not move', () => {
    expect(askRowSwipe({ id: 'a', canEdit: true })).toBeNull()
  })

  it('is null on a build that does not answer rowSwipe', () => {
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: () => false })
    expect(askRowSwipe({ id: 'a', canEdit: true })).toBeNull()
  })
})
