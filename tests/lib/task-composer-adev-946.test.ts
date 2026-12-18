/**
 * ADEV-946: one add-task composer. The rules it decides for every surface:
 * may this person add here, which lists a `#tag` names, and what the bar shows by default.
 */
import { describe, it, expect } from 'vitest'
import { composerAccess } from '@/lib/task-composer'
import { listNameMatchesHashtag, filterListsForHashtag } from '@/lib/quick-add'
import { parseTaskInput } from '@/lib/parse-task-input'
import { composerDefaultsForDisplay } from '@/lib/task-defaults-priority'
import type { TaskList, User } from '@/types/task'

const me = { id: 'me' } as User
const list = (over: Record<string, unknown>) =>
  ({ id: 'l1', name: 'Groceries', ownerId: 'owner', listMembers: [], ...over }) as unknown as TaskList

describe('ADEV-946 composerAccess', () => {
  it('offers the bar on a list the person owns', () => {
    expect(composerAccess({ surface: 'list', list: list({ ownerId: 'me' }), user: me })).toBe('compose')
  })

  it('offers Copy List, not the bar, on a read-only public list', () => {
    const pub = list({ privacy: 'PUBLIC', publicListType: 'read_only' })
    expect(composerAccess({ surface: 'list', list: pub, user: me })).toBe('copy')
  })

  it('offers Copy List when viewing from featured, unless the list is collaborative', () => {
    expect(composerAccess({ surface: 'list', list: list({ ownerId: 'me' }), user: me, isViewingFromFeatured: true })).toBe('compose')
    expect(composerAccess({ surface: 'list', list: list({}), user: me, isViewingFromFeatured: true })).toBe('copy')
    expect(composerAccess({ surface: 'list', list: list({ privacy: 'PUBLIC', publicListType: 'collaborative' }), user: me, isViewingFromFeatured: true })).toBe('compose')
  })

  it('a board column on a read-only public list offers nothing (RED before ADEV-946: it always drew the bar)', () => {
    const pub = list({ privacy: 'PUBLIC', publicListType: 'read_only' })
    expect(composerAccess({ surface: 'boardColumn', list: pub, user: me })).toBe('none')
    expect(composerAccess({ surface: 'project', list: pub, user: me })).toBe('none')
  })

  it('a board column with no known list (My Tasks) still composes', () => {
    expect(composerAccess({ surface: 'projectBoardColumn', list: undefined, user: me })).toBe('compose')
  })
})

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

describe('ADEV-946 display defaults', () => {
  it('uses the list default priority and finds its default assignee among the members', () => {
    const other = { id: 'u2', name: 'Other' } as User
    const l = list({ defaultPriority: 2, defaultAssigneeId: 'u2' })
    expect(composerDefaultsForDisplay(l, me, [other])).toEqual({ priority: 2, assignee: other })
  })

  it('defaults My Tasks to the current user', () => {
    expect(composerDefaultsForDisplay(undefined, me, [], 'my-tasks')).toEqual({ priority: 0, assignee: me })
  })
})
