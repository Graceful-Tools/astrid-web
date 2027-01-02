/**
 * AWTD-1660 — GET/PUT /api/v1/projects/:id/board-rows: which lists a person's
 * project board shows as rows, saved on the server per person per project so
 * it follows them across devices.
 *
 * Authorisation is three existing rules, not new ones:
 *   - projectModeGate (lib/project-mode.ts): no project_mode, no board.
 *   - authorizeProjectAttach (lib/projects-service.ts): the project's owner or
 *     a member — the people the sidebar lists the project for.
 *   - canSeeList (lib/prisma8-filters.ts): a person can only add a
 *     list they can see.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

/** What the three queries answer. */
const savedView = vi.fn()
const saveView = vi.fn()
const visibleLists = vi.fn()
/** What the first save asked to create and to update. */
const firstSave = () => saveView.mock.calls[0][0].args[0]

vi.mock('@/lib/projects-service', () => ({
  authorizeProjectAttach: vi.fn(),
}))

vi.mock('@/lib/project-mode', () => ({
  projectModeGate: vi.fn(),
  PROJECT_MODE_FEATURE_KEY: 'project_mode',
}))

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {
    constructor(msg = 'Unauthorized') { super(msg); this.name = 'UnauthorizedError' }
  }
  class ForbiddenError extends Error {
    constructor(msg = 'Forbidden') { super(msg); this.name = 'ForbiddenError' }
  }
  return {
    authenticateAPI: vi.fn(),
    requireScopes: vi.fn((auth: { scopes?: string[] }, scopes: string[]) => {
      const granted: string[] = auth.scopes ?? []
      if (granted.includes('*')) return
      const missing = scopes.filter(s => !granted.includes(s))
      if (missing.length > 0) throw new ForbiddenError(`Missing scopes: ${missing.join(', ')}`)
    }),
    UnauthorizedError,
    ForbiddenError,
    getDeprecationWarning: vi.fn(() => null),
  }
})

import { GET, PUT } from '@/app/api/v1/projects/[id]/board-rows/route'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { authorizeProjectAttach } from '@/lib/projects-service'
import { canSeeList } from '@/lib/prisma8-filters'
import { projectModeGate } from '@/lib/project-mode'

const mockAuth = vi.mocked(authenticateAPI)
const mockAttach = vi.mocked(authorizeProjectAttach)
const mockGate = vi.mocked(projectModeGate)

const auth = {
  userId: 'u1',
  source: 'session' as const,
  scopes: ['*'],
  isAIAgent: false,
  user: { id: 'u1', email: 'u1@example.com', name: 'U', isAIAgent: false },
}

const context = { params: Promise.resolve({ id: 'p1' }) }

function req(method: 'GET' | 'PUT', body?: unknown) {
  return new NextRequest('http://localhost/api/v1/projects/p1/board-rows', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma8.reset()
  prisma8.answer('ProjectBoardView.first', savedView)
  prisma8.answer('ProjectBoardView.upsert', saveView)
  prisma8.answer('TaskList.all', visibleLists)
  mockAuth.mockResolvedValue(auth as never)
  mockGate.mockResolvedValue(null)
  mockAttach.mockResolvedValue({ ok: true })
})

describe('project_mode gating (AWTD-1660)', () => {
  it('GET answers with the gate\'s refusal for a user without project_mode', async () => {
    mockGate.mockResolvedValue(NextResponse.json({ reason: 'not_granted' }, { status: 403 }))
    const res = await GET(req('GET'), context as never)
    expect(res.status).toBe(403)
    expect(savedView).not.toHaveBeenCalled()
  })

  it('PUT answers with the gate\'s refusal and saves nothing', async () => {
    mockGate.mockResolvedValue(NextResponse.json({ error: 'Not found' }, { status: 404 }))
    const res = await PUT(req('PUT', { listIds: ['l1'] }), context as never)
    expect(res.status).toBe(404)
    expect(saveView).not.toHaveBeenCalled()
  })
})

describe('GET /api/v1/projects/:id/board-rows (AWTD-1660)', () => {
  it('returns null listIds when nothing is saved, so the client shows the default rows', async () => {
    savedView.mockResolvedValue(null)
    const res = await GET(req('GET'), context as never)
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ listIds: null })
  })

  it('returns the saved rows minus any list the person can no longer see', async () => {
    savedView.mockResolvedValue({ listIds: ['l1', 'gone', 'l2'] })
    visibleLists.mockResolvedValue([{ id: 'l2' }, { id: 'l1' }])
    const res = await GET(req('GET'), context as never)
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ listIds: ['l1', 'l2'] })
  })

  it('reads the row for THIS person and THIS project', async () => {
    savedView.mockResolvedValue(null)
    await GET(req('GET'), context as never)
    expect(savedView).toHaveBeenCalledWith(
      expect.objectContaining({ where: [{ userId: 'u1', projectId: 'p1' }] }),
    )
  })

  it('404s a project that does not exist and 403s one the person is not on', async () => {
    mockAttach.mockResolvedValueOnce({ error: 'not_found' })
    expect((await GET(req('GET'), context as never)).status).toBe(404)
    mockAttach.mockResolvedValueOnce({ error: 'forbidden' })
    expect((await GET(req('GET'), context as never)).status).toBe(403)
  })
})

describe('PUT /api/v1/projects/:id/board-rows (AWTD-1660)', () => {
  it('saves the chosen rows, in order, per person per project', async () => {
    visibleLists.mockResolvedValue([{ id: 'l1' }, { id: 'l2' }])
    saveView.mockResolvedValue({ listIds: ['l2', 'l1'] })
    const res = await PUT(req('PUT', { listIds: ['l2', 'l1'] }), context as never)
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ listIds: ['l2', 'l1'] })
    expect(firstSave()).toEqual({
      conflictOn: ['userId', 'projectId'],
      create: { userId: 'u1', projectId: 'p1', listIds: ['l2', 'l1'], rowsSaved: true },
      update: { listIds: ['l2', 'l1'], rowsSaved: true },
    })
  })

  it('checks list access with the shared visibility rule, not a hand-rolled one', async () => {
    visibleLists.mockResolvedValue([{ id: 'l1' }])
    saveView.mockResolvedValue({ listIds: ['l1'] })
    await PUT(req('PUT', { listIds: ['l1'] }), context as never)
    const { where } = visibleLists.mock.calls[0][0]
    const { getPrisma8 } = await import('@/lib/prisma8')
    await (await getPrisma8()).orm.public.TaskList.where(await canSeeList('u1')).all()
    expect(where).toEqual([{ id: { in: ['l1'] } }, visibleLists.mock.calls[1][0].where[0]])
  })

  it('refuses a list the person cannot read, and saves nothing', async () => {
    visibleLists.mockResolvedValue([{ id: 'l1' }])
    const res = await PUT(req('PUT', { listIds: ['l1', 'someone-elses'] }), context as never)
    expect(res.status).toBe(403)
    await expect(res.json()).resolves.toMatchObject({ listIds: ['someone-elses'] })
    expect(saveView).not.toHaveBeenCalled()
  })

  it('removing every row saves an empty board', async () => {
    saveView.mockResolvedValue({ listIds: [], rowsSaved: true })
    const res = await PUT(req('PUT', { listIds: [] }), context as never)
    expect(res.status).toBe(200)
    expect(visibleLists).not.toHaveBeenCalled()
    await expect(res.json()).resolves.toMatchObject({ listIds: [] })
  })

  it('de-duplicates and rejects a malformed body', async () => {
    visibleLists.mockResolvedValue([{ id: 'l1' }])
    saveView.mockResolvedValue({ listIds: ['l1'] })
    await PUT(req('PUT', { listIds: ['l1', 'l1'] }), context as never)
    expect(firstSave().update).toEqual({ listIds: ['l1'], rowsSaved: true })

    expect((await PUT(req('PUT', { listIds: 'l1' }), context as never)).status).toBe(400)
    expect((await PUT(req('PUT', { listIds: [42] }), context as never)).status).toBe(400)
    expect((await PUT(req('PUT', { listIds: Array.from({ length: 101 }, (_, i) => `l${i}`) }), context as never)).status).toBe(400)
  })

  it('ADEV-735: saves the project view beside the rows, and a key left out stays as saved', async () => {
    saveView.mockResolvedValue({ listIds: ['l1'], viewMode: 'board', sortBy: 'list', filterPriority: '2' })
    const res = await PUT(req('PUT', { viewMode: 'board', sortBy: 'list', filterPriority: '2' }), context as never)
    expect(res.status).toBe(200)
    expect(firstSave().update).toEqual({ viewMode: 'board', sortBy: 'list', filterPriority: '2' })
    const body = await res.json()
    expect(body.listIds).toEqual(['l1'])
    expect(body.view).toMatchObject({ viewMode: 'board', sortBy: 'list', filterPriority: '2', filterDueDate: null, defaultListId: null })
  })

  // Saving a filter used to create the row with no lists, which read back as "every list removed":
  // the project opened empty after a reload.
  it('ADEV-1442: a first save of only the view does not say the rows were chosen', async () => {
    saveView.mockResolvedValue({ listIds: [], rowsSaved: false, filterPriority: '3' })
    const res = await PUT(req('PUT', { filterPriority: '3' }), context as never)
    const { create, update } = firstSave()
    expect(create).toEqual({ userId: 'u1', projectId: 'p1', rowsSaved: false, filterPriority: '3' })
    expect(update).toEqual({ filterPriority: '3' })
    await expect(res.json()).resolves.toMatchObject({ listIds: null, view: { filterPriority: '3' } })
  })

  it.each([
    ['only the view was ever saved', { listIds: [], rowsSaved: false }, null],
    ['every row was removed on purpose', { listIds: [], rowsSaved: true }, []],
    ['an empty row predates rowsSaved', { listIds: [], rowsSaved: null }, null],
    ['chosen rows predate rowsSaved', { listIds: ['l1'], rowsSaved: null }, ['l1']],
  ])('ADEV-1442: GET when %s', async (_name, row, expected) => {
    savedView.mockResolvedValue({ ...row, sortBy: 'priority' })
    visibleLists.mockResolvedValue([{ id: 'l1' }])
    const body = await (await GET(req('GET'), context as never)).json()
    expect(body.listIds).toEqual(expected)
    expect(body.view.sortBy).toBe('priority')
  })

  it('ADEV-1443: saves and returns the hidden board states', async () => {
    saveView.mockResolvedValue({ listIds: [], rowsSaved: false, filterHiddenStatuses: 'waiting,__done__' })
    const res = await PUT(req('PUT', { filterHiddenStatuses: 'waiting,__done__' }), context as never)
    expect(res.status).toBe(200)
    expect(firstSave().update).toEqual({ filterHiddenStatuses: 'waiting,__done__' })
    expect(saveView.mock.calls[0][0].select).toContain('filterHiddenStatuses')
    await expect(res.json()).resolves.toMatchObject({ view: { filterHiddenStatuses: 'waiting,__done__' } })
  })

  it('ADEV-735: null clears a view field', async () => {
    saveView.mockResolvedValue({ listIds: [] })
    await PUT(req('PUT', { sortBy: null }), context as never)
    expect(firstSave().update).toEqual({ sortBy: null })
  })

  it('ADEV-735: refuses a viewMode or sortBy it does not know', async () => {
    expect((await PUT(req('PUT', { viewMode: 'calendar' }), context as never)).status).toBe(400)
    expect((await PUT(req('PUT', { sortBy: 'assignee' }), context as never)).status).toBe(400)
    expect((await PUT(req('PUT', { filterPriority: 3 }), context as never)).status).toBe(400)
    expect(saveView).not.toHaveBeenCalled()
  })

  it('ADEV-735: accepts the list sort', async () => {
    saveView.mockResolvedValue({ listIds: [] })
    expect((await PUT(req('PUT', { sortBy: 'list' }), context as never)).status).toBe(200)
  })

  it('ADEV-735: a default list the person cannot see refuses the write', async () => {
    visibleLists.mockResolvedValue([])
    const res = await PUT(req('PUT', { defaultListId: 'someone-elses' }), context as never)
    expect(res.status).toBe(403)
    await expect(res.json()).resolves.toMatchObject({ listIds: ['someone-elses'] })
    expect(saveView).not.toHaveBeenCalled()
  })

  it('ADEV-735: GET returns the saved view, and drops a default list that is no longer visible', async () => {
    savedView.mockResolvedValue({ listIds: [], viewMode: 'list', sortBy: 'list', defaultListId: 'gone' })
    visibleLists.mockResolvedValue([])
    const body = await (await GET(req('GET'), context as never)).json()
    expect(body.view).toMatchObject({ viewMode: 'list', sortBy: 'list', defaultListId: null, filterAssignee: null })
  })

  it('ADEV-735: GET with nothing saved has an all-null view', async () => {
    savedView.mockResolvedValue(null)
    const body = await (await GET(req('GET'), context as never)).json()
    expect(body.view.viewMode).toBeNull()
    expect(body.view.sortBy).toBeNull()
  })

  it('a person not on the project cannot save rows for it', async () => {
    mockAttach.mockResolvedValue({ error: 'forbidden' })
    const res = await PUT(req('PUT', { listIds: [] }), context as never)
    expect(res.status).toBe(403)
    expect(saveView).not.toHaveBeenCalled()
  })
})
