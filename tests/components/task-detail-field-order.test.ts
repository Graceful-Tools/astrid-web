/**
 * Task-detail fields in list mode: Who, Date, Priority, Lists (task 4dd640d9).
 *
 * Jon: *"Order (under task title): Who, Date, Priority, Lists. For Priority use
 * '!!!' as icon not a flag. Implement same order on all interfaces for list
 * mode (iOS, Mac, web — board details, mobile etc)."*
 *
 * Before this, web rendered When → Created by → Priority → Assignee → Lists,
 * and iOS and Mac each had Priority first and Who second. The SAME wrong order
 * written out three times, which is the argument for stating it once
 * (astrid-core's `detailLayout` rule, ADEV-951; the TypeScript copy is gone).
 *
 * Pinned at the source, the way iOS pins its inline SwiftUI rows: TaskFieldEditors
 * renders its rows in JSX with no order array to assert against at runtime, and
 * rendering the component in jsdom would need the twenty-odd props and pickers
 * it depends on to prove a thing about sequence.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { PRIORITY_ROW_GLYPH, priorityGlyph } from '@/lib/priority-glyph'

/** The order core's `detailLayout` rule answers, top to bottom under the title. */
function coreFieldOrder(): string[] {
  const core = loadCoreRules()
  expect(core, 'the vendored astrid-core build did not load').not.toBeNull()
  const answer = JSON.parse(core!.runJson(JSON.stringify({ kind: 'detailLayout' })))
  expect(answer.ok, JSON.stringify(answer)).toBe(true)
  return answer.value.fieldOrder
}

const TASK_DETAIL_LIST_MODE_ORDER = coreFieldOrder()

const src = readFileSync(
  join(process.cwd(), 'components/task-detail/TaskFieldEditors.tsx'),
  'utf8',
)

/**
 * Where each field's row is declared in the file.
 *
 * Rows are located by their TRANSLATION KEY, not by English text: the labels go
 * through `t()` (task bf57678e), so a literal search would silently find
 * nothing and every ordering assertion would compare -1 against -1.
 */
const ROW_KEYS: Record<string, string> = {
  Assignee: 'tasks.assignee',
  When: 'tasks.when',
  Priority: 'tasks.priority',
  Lists: 'navigation.lists',
}

/**
 * A row that has been EXTRACTED is still one of the four, and still has a
 * position here — the element in this file just names the component instead of
 * carrying the label (AWTD-1002 moved Lists into TaskDetailListsRow for the
 * oversized-file budget).
 *
 * So a row is found by either marker. Locating it by the component name alone
 * would be weaker: an inline row would then have no position at all and the
 * ordering assertions would go quiet, which is the failure mode the
 * translation-key comment above already warns about.
 */
const EXTRACTED_ROWS: Record<string, string> = {
  Lists: '<TaskDetailListsRow',
  // AWTD-1210 moved Priority out for the same budget reason.
  Priority: '<TaskDetailPriorityRow',
}

/** The extracted rows' own source, for assertions about what a row renders. */
const extractedSrc = (file: string) =>
  readFileSync(join(process.cwd(), 'components/task-detail', file), 'utf8')

function rowPosition(label: string): number {
  const key = ROW_KEYS[label]
  expect(key, `no translation key mapped for the ${label} row`).toBeDefined()

  const inline = `<TaskFieldRow label={t('${key}')}`
  const extracted = EXTRACTED_ROWS[label]
  const candidates = [inline, ...(extracted ? [extracted] : [])]

  const index = candidates.map(needle => src.indexOf(needle)).find(found => found > -1) ?? -1
  expect(index, `no ${candidates.join(' or ')} found`).toBeGreaterThan(-1)
  return index
}

describe('list-mode task detail field order (task 4dd640d9)', () => {
  it('asks core for the order: Who → Date → Priority → Lists', () => {
    expect(TASK_DETAIL_LIST_MODE_ORDER).toEqual(['assignee', 'when', 'priority', 'lists'])
  })

  it('renders Assignee before When', () => {
    expect(rowPosition('Assignee')).toBeLessThan(rowPosition('When'))
  })

  it('renders When before Priority', () => {
    expect(rowPosition('When')).toBeLessThan(rowPosition('Priority'))
  })

  it('renders Priority before Lists', () => {
    expect(rowPosition('Priority')).toBeLessThan(rowPosition('Lists'))
  })

  it('keeps the four in exactly the declared sequence', () => {
    // The pairwise checks above can all hold while a fifth field is spliced
    // into the middle; this asserts the sequence as a whole.
    const labels: Record<string, string> = {
      assignee: 'Assignee',
      when: 'When',
      priority: 'Priority',
      lists: 'Lists',
    }
    const positions = TASK_DETAIL_LIST_MODE_ORDER.map(field => rowPosition(labels[field]))
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })

  it('marks the Priority row with !!! rather than a flag', () => {
    // The row itself moved to TaskDetailPriorityRow (AWTD-1210), so what it
    // renders is asserted there; TaskFieldEditors only decides where it sits.
    const row = extractedSrc('TaskDetailPriorityRow.tsx')

    expect(row, 'the priority row still uses the flag icon').not.toContain('FlagIcon')
    // The marker is one component so the JSX stays on one line; follow it
    // through rather than asserting only that *something* is passed as an icon.
    expect(row).toContain('<PriorityRowIcon />')
    expect(row).toMatch(/function PriorityRowIcon\(\)[\s\S]*?\{PRIORITY_ROW_GLYPH\}/)
  })

  it('imports the glyph rather than typing "!!!" into the JSX', () => {
    expect(extractedSrc('TaskDetailPriorityRow.tsx')).toMatch(/from ['"]@\/lib\/priority-glyph['"]/)
  })

  it('no longer imports the flag icon at all', () => {
    // Left behind, it invites the next row to reach for it.
    expect(src).not.toContain('Flag as FlagIcon')
  })
})

describe('priority glyphs', () => {
  it('uses the vocabulary the rest of the app speaks', () => {
    expect([0, 1, 2, 3].map(priorityGlyph)).toEqual(['○', '!', '!!', '!!!'])
  })

  it('labels the row with !!! whatever the task priority is', () => {
    // The row names the field; the picker beside it reports the value. So the
    // marker must not follow the task's own priority.
    expect(PRIORITY_ROW_GLYPH).toBe('!!!')
  })

  it('falls back to the none-glyph for junk rather than rendering undefined', () => {
    expect(priorityGlyph(null)).toBe('○')
    expect(priorityGlyph(undefined)).toBe('○')
    expect(priorityGlyph(99)).toBe('○')
    expect(priorityGlyph(-1)).toBe('○')
  })
})
