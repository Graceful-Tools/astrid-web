// @vitest-environment jsdom
/**
 * ADEV-1691: who `@` offers is astrid-core's `mentionCandidates` (ADEV-1690). The rule is not in the
 * browser build, so its `@` cases are replayed through the function and the hook web draws with.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useChatMentions } from '@/hooks/use-chat-mentions'
import { matchesMention, mentionPeople } from '@/lib/mention-people'
import type { User } from '@/types/task'

interface CoreList { id: string; projectId?: string; owner?: User; admins?: User[]; listMembers?: Array<{ user?: User }> }
interface CoreProject { id: string; owner?: User; members?: Array<{ user?: User }> }
interface Case {
  name: string
  request: {
    triggerKind: string; query: string; me: string
    task: { creator?: User; assignee?: User; listIds?: string[] }
    lists: CoreList[]; projects?: CoreProject[]; users: User[]
  }
  answer: { value: Array<{ id: string; label: string; secondary: string | null; isAgent: boolean }> }
}

const { cases } = JSON.parse(
  readFileSync(path.join(process.cwd(), 'packages', 'astrid-rules', 'fixtures', 'mention-candidates.json'), 'utf8'),
) as { cases: Case[] }
const mentions = cases.filter(c => c.request.triggerKind === 'mention')

describe('ADEV-1691 `@` offers who astrid-core offers (mention-candidates.json)', () => {
  it('has the project cases, so it cannot pass by matching nothing', () => {
    expect(mentions.filter(c => c.request.projects?.length).length).toBeGreaterThanOrEqual(2)
  })

  it.each(mentions.map(c => [c.name, c.request, c.answer.value] as const))('%s', (_name, request, expected) => {
    const lists = request.lists.filter(list => request.task.listIds?.includes(list.id))
    const projectPeople = new Map(lists.map(list => {
      const project = request.projects?.find(({ id }) => id === list.projectId)
      return [list.id, [project?.owner, ...(project?.members ?? []).map(({ user }) => user)].filter((user): user is User => !!user)]
    }))
    const people = mentionPeople({
      agents: request.users.filter(user => user.isAIAgent), task: request.task, lists, projectPeople, me: request.me,
    }).filter(user => matchesMention(user, request.query))
    // The hook draws the rows. The query is matched above, because an address holds a second `@`, and
    // finding the trigger is another rule.
    const { result } = renderHook(() => useChatMentions({ mentionableUsers: people, currentUserId: request.me }))
    act(() => { result.current.handleTextChange('@', 1) })
    expect(result.current.autocompleteItems.map(item => ({
      id: item.id, label: item.label, secondary: item.secondaryLabel ?? null, isAgent: !!item.isAIAgent,
    }))).toEqual(expected.map(({ id, label, secondary, isAgent }) => ({ id, label, secondary, isAgent })))
  })
})
