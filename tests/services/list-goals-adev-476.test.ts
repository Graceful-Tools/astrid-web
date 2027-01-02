/**
 * ADEV-476 — any list can have goals and guardrails, whether or not it is in a group. The first save
 * on a list with no project gives it a quiet project of its own: not a board, not a group, no key,
 * and the list's own `projectId` untouched. A second save reuses it; a non-admin cannot start it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taskList: { findUnique: vi.fn(), findMany: vi.fn() },
    project: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    goalLink: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() },
    task: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: vi.fn(async () => []),
  },
}))

import { prisma } from '@/lib/prisma'
import { prisma8 } from '@/tests/helpers/fake-prisma8'
import { createProjectFromList, listProjectsForUser } from '@/lib/projects-service'
import { getListGoals, setListGoals } from '@/services/project-goals.service'

const STATED = { goals: [{ id: 'g1', statement: 'Ship it' }], guardrails: [] }
const QUIET = {
  id: 'quiet-1', name: 'Build', ownerId: 'owner', goalsAndGuardrails: null,
  members: [{ userId: 'owner', role: 'admin' }, { userId: 'padmin', role: 'admin' }],
  lists: [], goalsLists: [{ id: 'l1', ownerId: 'owner', listMembers: [] }],
}

/** The list as the first save reads it, before it has a project. */
const STORED = {
  id: 'l1', ownerId: 'owner', name: 'Build', description: null, color: '#fff', imageUrl: null,
  listType: 'regular', projectId: null, goalsProjectId: null,
}

function list(overrides: Record<string, unknown> = {}) {
  return {
    id: 'l1', ownerId: 'owner', privacy: 'PRIVATE', publicListType: null, listType: 'regular', isVirtual: false,
    projectId: null, goalsProjectId: null, project: null, goalsProject: null,
    listMembers: [{ userId: 'padmin', role: 'admin' }, { userId: 'plain', role: 'member' }],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.taskList.findUnique).mockResolvedValue(list() as never)
  vi.mocked(prisma.project.findUnique).mockResolvedValue(QUIET as never)
  prisma8.reset()
  prisma8.answer('TaskList.first', STORED)
  prisma8.answer('TaskList.updateAndCount', 1)
  prisma8.answer('Project.create', { id: 'quiet-1' })
  prisma8.answer('Project.first', QUIET)
})

const created = () => prisma8.calls('Project.create')

describe('ADEV-476 saving a first goal on a list with no project', () => {
  it('creates one quiet project, stores the goal, and never sets the list projectId', async () => {
    const result = await setListGoals('l1', 'padmin', STATED)
    expect(result.ok).toBe(true)
    expect(created()).toHaveLength(1)
    const data = created()[0].args[0] as Record<string, unknown>
    expect(data.goalsOnly).toBe(true)
    expect(data.key).toBeUndefined() // no task-ID prefix: identifiers do not change
    expect(data.ownerId).toBe('owner')
    // The link is goalsProjectId only: the list keeps projectId null, so its board state, view and sidebar entry are unchanged.
    expect(prisma8.calls('TaskList.updateAndCount')).toMatchObject([
      { where: [{ id: 'l1', goalsProjectId: null, projectId: null }], args: [{ goalsProjectId: 'quiet-1' }] },
    ])
    expect(prisma8.calls('TaskList.updateFirst')).toEqual([])
    const stored = vi.mocked(prisma.project.update).mock.calls.find(call => 'goalsAndGuardrails' in call[0].data)
    expect(stored).toBeTruthy()
  })

  it('reuses the project on a second save', async () => {
    vi.mocked(prisma.taskList.findUnique).mockResolvedValue(list({ goalsProjectId: 'quiet-1', goalsProject: QUIET }) as never)
    const result = await setListGoals('l1', 'padmin', STATED)
    expect(result.ok).toBe(true)
    expect(created()).toEqual([])
  })

  it('lets a non-admin neither create the project nor store goals', async () => {
    const result = await setListGoals('l1', 'plain', STATED)
    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(created()).toEqual([])
    expect(prisma.project.update).not.toHaveBeenCalled()
  })

  it('creates nothing when the save states nothing, or the body is refused', async () => {
    expect((await setListGoals('l1', 'padmin', { goals: [], guardrails: [] })).ok).toBe(true)
    expect(await setListGoals('l1', 'padmin', { goals: 'nope' })).toMatchObject({ ok: false, status: 400 })
    expect(created()).toEqual([])
  })

  it('reports the quiet project for agents and lets a list admin edit it', async () => {
    vi.mocked(prisma.taskList.findUnique).mockResolvedValue(
      list({ goalsProjectId: 'quiet-1', goalsProject: { ...QUIET, goalsAndGuardrails: STATED } }) as never,
    )
    const result = await getListGoals('l1', 'padmin')
    expect(result).toMatchObject({ ok: true, value: { projectId: 'quiet-1', canEdit: true, goals: STATED.goals } })
  })
})

describe('ADEV-476 a list admin who is not a project manager', () => {
  const GROUP = { ...QUIET, id: 'group-1', members: [{ userId: 'owner', role: 'admin' }], lists: [{ id: 'l1', ownerId: 'owner', listMembers: [] }], goalsLists: [] }

  it('cannot overwrite the goals of the group their list is in, and cannot edit them', async () => {
    vi.mocked(prisma.taskList.findUnique).mockResolvedValue(list({ projectId: 'group-1', project: GROUP }) as never)
    expect(await setListGoals('l1', 'padmin', STATED)).toMatchObject({ ok: false, status: 403 })
    expect(prisma.project.update).not.toHaveBeenCalled()
    expect(await getListGoals('l1', 'padmin')).toMatchObject({ ok: true, value: { canEdit: false } })
  })

  it('does not become a project admin of the quiet project, so losing the list loses the goals', async () => {
    await setListGoals('l1', 'padmin', STATED)
    const { members } = created()[0].args[0] as { members: (rows: { create: (row: object) => object }) => object }
    expect(members({ create: seat => seat })).toEqual({ userId: 'owner', role: 'admin' })
  })
})

describe('ADEV-476 a quiet project is not a group or a board', () => {
  it('is left out of the project list the sidebar and Settings read', async () => {
    prisma8.answer('Project.all', [])
    await listProjectsForUser('owner')
    expect(prisma8.calls('Project.all')[0].where).toContainEqual({ goalsOnly: false })
  })

  it('is adopted, goals and all, when the person turns the board on', async () => {
    prisma8.answer('TaskList.first', { ...STORED, goalsProjectId: 'quiet-1' })
    prisma8.answer('TaskList.updateFirst', { id: 'l1', projectId: 'quiet-1' })
    prisma8.answer('Project.updateAndCount', 1)
    await createProjectFromList('owner', 'l1')
    expect(created()).toEqual([])
    expect(prisma8.calls('Project.updateAndCount')).toMatchObject([{ where: [{ id: 'quiet-1' }], args: [{ goalsOnly: false }] }])
    expect(prisma8.calls('TaskList.updateFirst')).toMatchObject([{
      where: [{ id: 'l1' }],
      args: [{ projectId: 'quiet-1', projectJoinedAt: expect.any(Date), goalsProjectId: null, listType: 'regular' }],
    }])
  })
})
