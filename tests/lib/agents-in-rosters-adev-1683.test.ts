/**
 * ADEV-1683: the web puts the agents in a project to astrid-core as agents, with whose each one is.
 * Sent as a person, or a personal one sent as a shared one, core would offer roles nobody can give.
 */
import { describe, expect, it } from 'vitest'
import { coreAgentOf, drawnRoster, projectRoster, type ListMembersAnswer } from '@/lib/list-roster'

const person = (id: string) => ({ id, name: id, image: null, isAIAgent: false })
const shared = { ...person('SH'), isAIAgent: true }
const personal = { ...person('AG'), isAIAgent: true, agent: { owner: { id: 'PM' } } }

const MEMBERS = [
  { user: person('PO'), role: 'owner' as const },
  { user: person('PM'), role: 'member' as const },
  { user: shared, role: 'member' as const },
  { user: personal, role: 'member' as const },
]
const ANSWER: ListMembersAnswer = {
  members: [{ id: 'LO', name: 'LO', role: 'owner', type: 'member' }],
  projectMembers: MEMBERS.map(({ user, role }) => ({ user, projectRole: role, role: role === 'owner' ? 'admin' : role })),
  project: { id: 'P', name: 'Launch', kind: 'ordinary' },
}

describe('agents in a project, as the web draws them (ADEV-1683)', () => {
  it('tells core whose each one is', () => {
    expect([person('PM'), shared, personal, { isAIAgent: true, agent: { owner: null } }, null].map(coreAgentOf))
      .toEqual([undefined, { shared: true }, { ownerId: 'PM' }, {}, undefined])
  })

  it("offers no project role for an agent, and lets its owner take only their own out", () => {
    const rows = (userId: string) => projectRoster({ id: 'P', name: 'Launch' }, { members: MEMBERS, canManage: userId === 'PO' }, userId).fromProject
    const may = (userId: string, agent: string) => rows(userId).find(row => row.userId === agent)
    for (const agent of ['SH', 'AG']) {
      expect(may('PO', agent)?.projectRoleChoices).not.toContain('admin')
      expect(may('PO', agent)?.canRemoveFromProject).toBe(true)
    }
    expect(may('PM', 'AG')?.canRemoveFromProject).toBe(true)
    expect(may('PM', 'SH')?.canRemoveFromProject).toBe(false)
  })

  it('offers no admin seat on a list for somebody\'s agent whose owner has none there', () => {
    const roster = drawnRoster({ id: 'L1' }, ANSWER, 'LO')
    const row = (userId: string) => roster?.fromProject.find(each => each.userId === userId)
    expect(row('AG')?.listRoleChoices).toEqual([])
    expect(row('AG')?.agent).toMatchObject({ ownerId: 'PM' })
    expect(row('PM')?.listRoleChoices.map(choice => choice.role)).toContain('admin')
  })
})
