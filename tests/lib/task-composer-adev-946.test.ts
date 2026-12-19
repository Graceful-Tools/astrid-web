/**
 * ADEV-946: one add-task composer. Which lists a `#tag` names, in the dropdown and in the parser.
 * The gate and the defaults it used to pin here are core's now (ADEV-950):
 * tests/lib/core-rules-composer-adev-950.test.ts and tests/components/task-composer-adev-950.test.tsx.
 */
import { describe, it, expect } from 'vitest'
import { listNameMatchesHashtag, filterListsForHashtag } from '@/lib/quick-add'
import { parseTaskInput } from '@/lib/parse-task-input'
import type { TaskList } from '@/types/task'

const list = (over: Record<string, unknown>) =>
  ({ id: 'l1', name: 'Groceries', ownerId: 'owner', listMembers: [], ...over }) as unknown as TaskList

describe('ADEV-946 one #list matcher', () => {
  it('matches the dashed, underscored and squashed spellings exactly', () => {
    for (const tag of ['mom-tasks', 'mom_tasks', 'momtasks', 'mom tasks']) {
      expect(listNameMatchesHashtag('Mom Tasks', tag, 'exact')).toBe(true)
    }
    expect(listNameMatchesHashtag('Mom Tasks', 'mom', 'exact')).toBe(false)
  })

  it('the parser names the same lists as the exact matcher', () => {
    const lists = [list({ id: 'mom', name: 'Mom Tasks' })]
    for (const tag of ['mom-tasks', 'mom_tasks', 'momtasks']) {
      const parsed = parseTaskInput(`call #${tag}`, 'other', undefined, lists, false, 'en')
      expect(parsed.listIds, tag).toContain('mom')
      expect(listNameMatchesHashtag('Mom Tasks', tag, 'exact')).toBe(true)
    }
  })

  it('suggests by substring over the same spellings', () => {
    expect(listNameMatchesHashtag('Mom Tasks', 'om-t', 'partial')).toBe(true)
    expect(listNameMatchesHashtag('Mom Tasks', 'omt', 'partial')).toBe(true)
    expect(filterListsForHashtag([list({ name: 'Mom Tasks' })], 'omt')).toHaveLength(1)
  })
})
