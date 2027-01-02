// @vitest-environment node
/**
 * ADEV-1450 — Sort & Filters' rows, choices and order are astrid-core's, for a list and a project.
 * Asked of the committed browser build itself. Web's rows before it loads must be the same ones.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { FILTER_ROWS } from '@/components/list-settings/filter-options'
import {
  coreGroups,
  fallbackGroups,
  type FilterGroup,
  type SortAndFilterInput,
} from '@/components/list-settings/sort-and-filter-groups'
import { setProjectViewCore } from '@/lib/project-view'
import { VIEW_NO_FILTER } from '@/lib/view-filters'

glue.initSync({ module: readFileSync(join(process.cwd(), 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')) })

const PROJECT = {
  customStates: [{ role: 'custom-review', name: 'Review', order: 0 }],
  namedLists: [{ id: 'web', name: 'Web' }, { id: 'ios', name: 'iOS' }],
  projectId: 'p1',
}
const input = (surface: SortAndFilterInput['surface'],values: Partial<SortAndFilterInput['values']> = {}, policyStated = false): SortAndFilterInput => ({
  ...PROJECT,
  surface,
  policyStated,
  values: { sortBy: 'auto', ...VIEW_NO_FILTER, ...values },
})

/** What a row offers, without the words, which are each side's own. */
const offered = (groups: FilterGroup[] | null) =>
  groups?.map(group =>
    group.kind === 'single'
      ? { field: group.field, picks: group.picks.map(({ value, isSelected, title }) => ({ value, isSelected, title })) }
      : { field: group.field, multi: group.multi },
  )

beforeEach(() => setProjectViewCore(request => glue.runJson(request)))
afterEach(() => setProjectViewCore(null))

const CASES: [string, SortAndFilterInput][] = [
  ['a list with nothing saved', input('list')],
  ['a list where a policy is stated', input('list', {}, true)],
  ['a list still saved as sorted by a withdrawn policy', input('list', { sortBy: 'policy' })],
  ['a list with filters saved', input('list', { filterPriority: '3', filterInLists: 'list:ios', filterHiddenStatuses: 'waiting,custom-review' })],
  ['a list filtered by one that is gone', input('list', { filterInLists: 'list:gone' })],
  ['a project with nothing saved', input('project', { sortBy: 'list' })],
  ['a project showing one board state', input('project', { filterHiddenStatuses: 'waiting,__inbox__,ready,doing,__done__' })],
  ['My Tasks with nothing saved', { ...input('myTasks'), customStates: null }],
  ['My Tasks showing what others recently assigned', { ...input('myTasks', { includeAssigned: 'recent' }), customStates: null }],
  ['My Tasks with filters saved', { ...input('myTasks', { filterInLists: 'list:ios', filterHiddenStatuses: 'waiting', filterRepeating: 'daily' }), customStates: null }],
]

describe('Sort & Filters is core\'s (ADEV-1450)', () => {
  it('the browser build answers both sheets', () => {
    expect(glue.kinds()).toEqual(expect.arrayContaining(['listFilterOptions', 'projectViewFilterOptions']))
  })

  it.each(CASES)('%s: the rows before core has loaded are core\'s', (_name, asked) => {
    const core = offered(coreGroups(asked))
    expect(core?.length).toBeGreaterThan(5)
    expect(offered(fallbackGroups(asked))).toEqual(core)
  })

  it('ADEV-1560: My Tasks offers a list\'s rows but Assignee, which is what My Tasks is', () => {
    const fields = (surface: SortAndFilterInput['surface']) => coreGroups(input(surface))?.map(group => group.field)
    expect(fields('myTasks')?.filter(field => field !== 'includeAssigned')).toEqual(fields('list')?.filter(field => field !== 'filterAssignee'))
  })

  it('ADEV-1741: only My Tasks offers "Assigned to me by others", under the date filter', () => {
    const fields = (surface: SortAndFilterInput['surface']) => coreGroups(input(surface))!.map(group => group.field)
    const mine = fields('myTasks')
    expect(mine[mine.indexOf('filterDueDate') + 1]).toBe('includeAssigned')
    expect([...fields('list'), ...fields('project')]).not.toContain('includeAssigned')
  })

  it('a person picked, whom core does not name, leaves the row\'s choices alone', () => {
    const assignee = coreGroups(input('list', { filterAssignee: 'u2' }))?.find(group => group.field === 'filterAssignee')
    expect(assignee?.kind === 'single' && assignee.picks.some(pick => pick.isSelected)).toBe(false)
  })

  it('a kind of row this build does not know is left out', () => {
    setProjectViewCore(() => JSON.stringify({ ok: true, value: { groups: [
      { field: 'filterSize', titleKey: 'x', kind: 'range', picks: [] },
      { field: 'filterPriority', titleKey: 'y', kind: 'single', picks: [] },
    ] } }))
    expect(coreGroups(input('list'))?.map(group => group.field)).toEqual(['filterPriority'])
  })

  it('every row and choice has words: web\'s own, or core\'s in the vendored catalog', () => {
    const catalog = JSON.parse(readFileSync('lib/i18n/core-strings/web/en.json', 'utf8')) as Record<string, string>
    const missing = CASES.flatMap(([, asked]) => coreGroups(asked) ?? []).flatMap(group => {
      const row = FILTER_ROWS[group.field]
      const keys = row ? [] : [group.titleKey]
      if (group.kind === 'single') {
        keys.push(...group.picks.filter(pick => !row?.options.some(option => option.value === pick.value)).map(pick => pick.titleKey))
      }
      return keys.filter(key => !catalog[key.replaceAll('.', '_')])
    })
    // After a re-pin that adds one: node scripts/sync-core-strings.mjs --rev <the same sha>.
    expect(missing).toEqual([])
  })
})
