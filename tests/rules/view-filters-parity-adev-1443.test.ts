/**
 * ADEV-1443, ADEV-1450 — a filter a person can save on a list can be saved on a project, and both
 * can save every filter astrid-core offers. Board state was a list's only for a month because each
 * side named its filters itself.
 *
 * Read from the schema and from the vendored core, so a filter core adds fails here on the re-pin
 * until both saved views have its column and lib/view-filters.ts names it. Its row needs no change.
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { coreGroups } from '@/components/list-settings/sort-and-filter-groups'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { setProjectViewCore } from '@/lib/project-view'
import { VIEW_FILTER_KEYS, VIEW_NO_FILTER } from '@/lib/view-filters'

/** Filters only a list has, each with its reason in lib/view-filters.ts. */
const LIST_ONLY = ['filterProjectField']

const schema = readFileSync('prisma/schema.prisma', 'utf8')

function filterColumns(model: string): string[] {
  const body = schema.match(new RegExp(`^model ${model} \\{\\n([\\s\\S]*?)^\\}`, 'm'))?.[1]
  if (!body) throw new Error(`no model ${model} in prisma/schema.prisma`)
  return [...body.matchAll(/^\s+(filter\w+)\s+String\?/gm)].map(match => match[1]).sort()
}

/** The filters core offers on `surface`, by the field each saves. */
function coreFields(surface: 'list' | 'project'): string[] {
  const groups = coreGroups({
    surface,
    values: { sortBy: 'auto', ...VIEW_NO_FILTER },
    namedLists: [],
    projectId: 'p1',
    customStates: null,
    policyStated: false,
  })
  if (!groups) throw new Error('astrid-core did not answer')
  return groups.map(group => group.field).filter(field => field !== 'sortBy').sort()
}

beforeAll(() => {
  const core = loadCoreRules()
  if (!core) throw new Error('packages/astrid-rules did not load')
  setProjectViewCore(core.runJson)
})
afterAll(() => setProjectViewCore(null))

describe('a list and a project save the filters core offers (ADEV-1443, ADEV-1450)', () => {
  it('a project view has a column for every filter core offers, and no other', () => {
    expect(filterColumns('ProjectBoardView')).toEqual(coreFields('project'))
  })

  it('a list view has a column for every filter core offers, and only the stated extras', () => {
    expect(filterColumns('UserListViewPreference')).toEqual([...coreFields('list'), ...LIST_ONLY].sort())
  })

  it('web names the same filters, for Clear all, the funnel\'s dot and both saved views', () => {
    expect([...VIEW_FILTER_KEYS].sort()).toEqual(coreFields('project'))
  })
})
