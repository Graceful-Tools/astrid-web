// @vitest-environment node
/**
 * ADEV-663: web's recently-completed preset table follows astrid-core's contract.
 *
 * packages/astrid-rules/fixtures/recently-completed-picks.json is generated in astrid-core
 * (`cargo xtask gen-core-contracts`, ADEV-577) and vendored like sidebar-projects.json. It lists
 * the nine rows in order, each with its window, and which row a stored window ticks. Every case is
 * replayed against lib/recently-completed-presets.ts, so editing one preset there goes red here
 * instead of silently splitting web from the iOS and Windows pickers.
 *
 * Compared: row order, each row's window, and the ticked row. Not compared: labels, which web
 * draws from its own strings (the core's `key` is the localisation key the native apps use).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RecentlyCompletedWindow } from '@/lib/recently-completed-window'
import { RECENTLY_COMPLETED_PRESETS, findPresetForWindow } from '@/lib/recently-completed-presets'

interface Row {
  isSelected: boolean
  key: string
  window: RecentlyCompletedWindow | null
}
interface Case {
  name: string
  request: { kind: string; window?: RecentlyCompletedWindow | null }
  answer: { ok: true; value: Row[] }
}

const fixture = JSON.parse(
  readFileSync(path.join(process.cwd(), 'packages', 'astrid-rules', 'fixtures', 'recently-completed-picks.json'), 'utf8'),
) as { cases: Case[] }

// 'last-7-days' <-> 'recently_completed.preset.last_7_days'
const keyFor = (id: string) => `recently_completed.preset.${id.replace(/-/g, '_')}`

describe('recently-completed presets vs astrid-core contract (ADEV-663)', () => {
  it('has cases to replay', () => {
    expect(fixture.cases.length).toBeGreaterThan(0)
  })

  for (const c of fixture.cases) {
    it(c.name, () => {
      const rows = c.answer.value
      expect(RECENTLY_COMPLETED_PRESETS.map((p) => ({ key: keyFor(p.id), window: p.window }))).toEqual(
        rows.map(({ key, window }) => ({ key, window })),
      )

      const ticked = findPresetForWindow(c.request.window ?? null)
      expect(rows.filter((r) => r.isSelected).map((r) => r.key)).toEqual(ticked ? [keyFor(ticked.id)] : [])
    })
  }
})
