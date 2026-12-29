/**
 * ADEV-1443 — a filter a person can save on a list can be saved on a project, and the other way
 * round. Board state was a list's only for a month because each side named its filters itself.
 *
 * Read from the schema, so a column added to one saved view and forgotten on the other fails here.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { VIEW_FILTER_KEYS } from '@/lib/view-filters'

/** Filters only a list has, each with its reason in lib/view-filters.ts. */
const LIST_ONLY = ['filterProjectField']

const schema = readFileSync('prisma/schema.prisma', 'utf8')

function filterColumns(model: string): string[] {
  const body = schema.match(new RegExp(`^model ${model} \\{\\n([\\s\\S]*?)^\\}`, 'm'))?.[1]
  if (!body) throw new Error(`no model ${model} in prisma/schema.prisma`)
  return [...body.matchAll(/^\s+(filter\w+)\s+String\?/gm)].map(match => match[1]).sort()
}

const shared = [...VIEW_FILTER_KEYS].sort()

describe('a list and a project save the same filters (ADEV-1443)', () => {
  it('a project view has a column for every shared filter, and no other', () => {
    expect(filterColumns('ProjectBoardView')).toEqual(shared)
  })

  it('a list view has a column for every shared filter, and only the stated extras', () => {
    expect(filterColumns('UserListViewPreference')).toEqual([...shared, ...LIST_ONLY].sort())
  })
})
