/**
 * ADEV-1240 (and ADEV-1203) — which view a chosen list opens in is astrid-core's `listOpening` rule:
 * packages/astrid-rules/fixtures/list-opening.json is generated in astrid-core and vendored at the
 * pinned revision. Every case is replayed through the core and through the table that answers until
 * the browser door has loaded, so the two cannot disagree.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listOpening, shouldOpenBoardOnListChoice, type ListOpeningInput } from '@/lib/board-mode-transition'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'

const PACKAGE_DIR = path.join(process.cwd(), 'packages', 'astrid-rules')
const core = loadCoreRulesFrom(PACKAGE_DIR)

interface Case {
  name: string
  request: ListOpeningInput & { kind: 'listOpening' }
  answer: { ok: true; value: { view: string } }
}
const fixture = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'fixtures', 'list-opening.json'), 'utf8')) as { cases: Case[] }

afterEach(() => resetBrowserCoreRulesForTests())

describe('ADEV-1240 the view a chosen list opens in (list-opening.json)', () => {
  it('reads the fixture, so it cannot pass by matching nothing', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(7)
  })

  for (const { name, request: { kind, ...input }, answer } of fixture.cases) {
    it(`core: ${name}`, () => {
      const asked: string[] = []
      resetBrowserCoreRulesForTests({
        runJson: request => { asked.push(request); return core.runJson(request) },
        answers: k => k === kind,
      })
      expect(listOpening(input)).toBe(answer.value.view)
      // Core itself answered: a build without the rule would fall through to the table.
      expect(asked.map(request => JSON.parse(core.runJson(request)))).toEqual([answer])
    })

    // Web asks this rule about lists only: a project opens by its own `projectView` (ADEV-1690), so
    // the table has no answer for one.
    if ('openingFor' in input && input.openingFor === 'project') continue

    it(`before the door has loaded: ${name}`, () => {
      expect(listOpening(input)).toBe(answer.value.view)
    })
  }
})

describe('shouldOpenBoardOnListChoice', () => {
  const phone = { pending: true, hasBoard: true, wide: false, touch: true, namesTask: false }

  it('opens the board on a phone, and on a tablet upright or on its side (ADEV-1240)', () => {
    expect(shouldOpenBoardOnListChoice(phone)).toBe(true)
    expect(shouldOpenBoardOnListChoice({ ...phone, wide: true })).toBe(true)
  })

  it('leaves desktop as it is', () => {
    expect(shouldOpenBoardOnListChoice({ ...phone, wide: true, touch: false })).toBe(false)
  })

  it('does not fight a person who switched back to rows (ADEV-1203)', () => {
    expect(shouldOpenBoardOnListChoice({ ...phone, pending: false })).toBe(false)
  })
})
