/**
 * Unit tests for lib/projects-service.
 *
 * This header used to describe `ensureUserStatusLists`, the per-user
 * status-list seeder. That function is gone — Stage D (task b7b0c2f5) deleted
 * status rows and moved the field to `Task.statusRole` — but the import of it
 * survived, naming an export that does not exist. Nothing compiled the test
 * tree, and esbuild drops an unused import rather than failing on it, so the
 * suite stayed green while importing a function that had been deleted.
 * (AWTD-916)
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { listProjectsForUser, addUserStatus, collectProjectMemberUserIds, createProjectFromList } from '@/lib/projects-service'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

// A query with no answer fails, so writing any list row would fail these tests too.
beforeEach(() => prisma8.reset())

const listRowsWritten = () =>
  ['create', 'createAll', 'createAndCount', 'upsert'].flatMap(method => prisma8.calls(`TaskList.${method}`))

describe('listProjectsForUser', () => {
  it('returns each project with only its own lists', async () => {
    // It used to fetch the per-user `listType: 'status'` rows and append them
    // to every project, so each board carried its columns as list rows. Stage
    // D (task b7b0c2f5) made columns config, so there is nothing to merge —
    // and, critically, this read no longer writes.
    prisma8.answer('Project.all', [
      { id: 'p1', name: 'Board A', members: [], lists: [{ id: 'domain-a', listType: 'regular' }] },
      { id: 'p2', name: 'Board B', members: [], lists: [] },
    ])

    const projects = await listProjectsForUser('user-1')

    expect(projects).toHaveLength(2)
    expect(projects[0].lists.map((l: any) => l.id)).toEqual(['domain-a'])
    expect(projects[1].lists).toEqual([])
  })

  /**
   * Task 41c90fd3 — `GET /api/v1/projects` must keep returning
   * `Project.customStates`.
   *
   * iOS renders a board's custom columns from this field
   * (`parseProjectCustomStates`), and it decodes leniently in both
   * directions: a missing field and a malformed one both degrade to "no
   * custom states" rather than failing the project. So if this side stopped
   * sending it, every iOS and Mac board would silently fall back to the three
   * defaults — cards in a custom column landing in Inbox, with no error
   * anywhere to notice.
   *
   * Nothing in the route names the field: it arrives because `fullProject`
   * has no `select`, which returns every scalar on `Project`. Narrowing
   * that to a `select` — the ordinary way someone would trim an
   * over-fetching query — would drop it without touching a line that mentions
   * `customStates`. These two assertions are what goes red in that case; the
   * key-set test in tests/api/v1-contract.test.ts is compile-time and would
   * still pass.
   */
  it('asks for every Project scalar, so customStates stays on the wire (task 41c90fd3)', async () => {
    prisma8.answer('Project.all', [])

    await listProjectsForUser('user-1')

    const [call] = prisma8.calls('Project.all')
    expect(call.include).toBeDefined()
    // A top-level `select` returns ONLY the named fields. If a future change
    // needs one, it must name `customStates` explicitly rather than silently
    // dropping it.
    if (call.select) expect(call.select).toContain('customStates')
  })

  it('passes customStates through to the caller untouched (task 41c90fd3)', async () => {
    // Free-form Json on the column, and `parseCustomStates` is deliberately
    // lenient about its contents — the service must not narrow or normalise
    // it on the way out.
    const states = [{ role: 'blocked', name: 'Blocked', order: 4 }]
    prisma8.answer('Project.all', [
      { id: 'p1', name: 'Board A', members: [], lists: [], customStates: states },
    ])

    const projects = await listProjectsForUser('user-1')

    expect((projects[0] as any).customStates).toEqual(states)
  })

  it('never writes on a plain read', async () => {
    // The lazy backfill that used to live here re-seeded the status rows on an
    // ordinary "list my projects" call — which would have undone the migration
    // within minutes of the deploy.
    prisma8.answer('Project.all', [{ id: 'p1', name: 'Board A', members: [], lists: [] }])

    await listProjectsForUser('user-1')

    expect(listRowsWritten()).toEqual([])
  })
})

describe('addUserStatus (task 1c7817f9 — project board #5)', () => {
  const USER = 'user-1'
  const PROJECT = 'project-1'

  /**
   * A custom state lives on `Project.customStates` and nowhere else since
   * Stage D (task b7b0c2f5), so the board has to exist and there is exactly
   * one write. The transaction this used to need existed only to keep the
   * legacy row and the JSON in lockstep.
   */
  beforeEach(() => {
    prisma8.answer('Project.first', { customStates: null })
    prisma8.answer('Project.updateAndCount', 1)
  })

  const boardSaves = () => prisma8.calls('Project.updateAndCount')

  /** The `customStates` the writer will be handed for this board. */
  const boardWith = (...states: Array<{ role: string; name: string; order: number }>) => {
    prisma8.answer('Project.first', { customStates: states })
  }

  /** What was written to `Project.customStates`. */
  const written = () => (boardSaves()[0]?.args[0] as any)?.customStates

  it('rejects an empty name', async () => {
    expect(await addUserStatus(USER, '   ', PROJECT)).toMatchObject({ error: 'invalid' })
    expect(boardSaves()).toEqual([])
  })

  it('rejects a duplicate name (case-insensitive)', async () => {
    boardWith({ role: 'custom-blocked', name: 'Blocked', order: 0 })
    expect(await addUserStatus(USER, ' blocked ', PROJECT)).toMatchObject({ error: 'duplicate' })
    expect(boardSaves()).toEqual([])
  })

  it('appends after the existing states with a unique custom role', async () => {
    boardWith({ role: 'custom-first', name: 'First', order: 0 })

    const result = await addUserStatus(USER, '  Blocked  ', PROJECT)

    expect(written()).toMatchObject([
      { role: 'custom-first', name: 'First' },
      { role: 'custom-blocked', name: 'Blocked' },
    ])
    if ('userIdsToInvalidate' in result) {
      expect([...result.userIdsToInvalidate]).toEqual([USER])
    }
  })

  it('REGRESSION (task 109d8a91): the state is stored on THIS board', async () => {
    // 05dc842 scoped the reader per-project and left the writer on
    // projectId: null, so every custom status was created and then rendered on
    // no board at all. Storing it on the project makes the two agree by
    // construction — there is no second place for it to go.
    await addUserStatus(USER, 'Blocked', PROJECT)

    expect(boardSaves()).toMatchObject([{ where: [{ id: PROJECT }] }])
  })

  it('REGRESSION (task 109d8a91): a status added on one board is not offered on another', async () => {
    // The duplicate check reads THIS board's states. Adding "Blocked" to board
    // B must not be refused because board A already has one.
    boardWith()

    expect(await addUserStatus(USER, 'Blocked', PROJECT)).toMatchObject({
      state: { name: 'Blocked' },
    })
  })

  it('refuses to create a custom status with no project to hang it on', async () => {
    // `customStates` is a column on the board. Without one there is nowhere to
    // store the state — fail loudly instead of writing an inert status.
    expect(await addUserStatus(USER, 'Blocked', '')).toMatchObject({ error: 'invalid' })
    expect(boardSaves()).toEqual([])
  })

  it('stores the state on the project and writes no list row (AWTD-562)', async () => {
    await addUserStatus(USER, 'Blocked', PROJECT)

    expect(written(), 'the custom state was never written to the project')
      .toMatchObject([{ role: 'custom-blocked', name: 'Blocked' }])
    expect(listRowsWritten(), 'Stage D deleted the rows; writing one recreates them').toEqual([])
  })

  it('returns the same role it stored', async () => {
    // A task points at its column by role, so the caller must be told the one
    // that was actually written.
    const result = await addUserStatus(USER, 'In Review', PROJECT)

    if ('state' in result) expect(result.state.role).toBe(written()[0].role)
  })

  it('does not write anything when the board is gone', async () => {
    prisma8.answer('Project.first', null)

    expect(await addUserStatus(USER, 'Blocked', PROJECT)).toMatchObject({ error: 'invalid' })
    expect(boardSaves()).toEqual([])
  })

  it('refuses a name that would shadow a built-in status', async () => {
    // Two columns called Ready is exactly the duplication this model removes.
    // The built-ins are config now, so this check compares NAMES: "Ready"
    // slugs to `custom-ready` and collides with no role at all.
    expect(await addUserStatus(USER, 'Ready', PROJECT)).toMatchObject({ error: 'invalid' })
    expect(boardSaves()).toEqual([])
  })

  it('disambiguates a custom role that collides with an existing one', async () => {
    boardWith({ role: 'custom-blocked', name: 'Blocked', order: 0 })

    await addUserStatus(USER, 'Blocked!', PROJECT)

    expect(written()[1].role).toBe('custom-blocked-2')
  })
})

// Cache-invalidation helper for project attach/detach happening outside
// attachListToProject (e.g. iOS PUT /api/v1/lists/:id changing projectId).
describe('collectProjectMemberUserIds', () => {
  it('returns owner + members across all given projects, deduped', async () => {
    prisma8.answer('Project.all', [
      { ownerId: 'owner-a', members: [{ userId: 'm1' }, { userId: 'm2' }] },
      { ownerId: 'owner-b', members: [{ userId: 'm2' }, { userId: 'm3' }] },
    ])
    const ids = await collectProjectMemberUserIds(['proj-a', 'proj-b'])
    expect(ids.sort()).toEqual(['m1', 'm2', 'm3', 'owner-a', 'owner-b'].sort())
  })

  it('skips null/undefined/empty ids and avoids the query when none remain', async () => {
    const ids = await collectProjectMemberUserIds([null, undefined, ''])
    expect(ids).toEqual([])
    expect(prisma8.calls('Project.all')).toEqual([])
  })

  it('queries only the valid project ids', async () => {
    prisma8.answer('Project.all', [{ ownerId: 'owner-a', members: [] }])
    await collectProjectMemberUserIds([null, 'proj-a'])
    expect(prisma8.calls('Project.all')).toMatchObject([{ where: [{ id: { in: ['proj-a'] } }] }])
  })
})

// Atomic create-board: create project + attach list in one transaction.
describe('createProjectFromList', () => {
  const USER = 'owner-1'

  // Drive the validation branches: they all return before any write, after a
  // single look at the list. A write has no answer, so it would fail the test.
  const txWithList = (list: object | null) => prisma8.answer('TaskList.first', list)

  it('list_not_found when the list is missing', async () => {
    txWithList(null)
    expect(await createProjectFromList(USER, 'l1')).toEqual({ error: 'list_not_found' })
  })

  it('forbidden when the user does not own the list', async () => {
    txWithList({ id: 'l1', ownerId: 'someone', listType: 'regular', projectId: null })
    expect(await createProjectFromList(USER, 'l1')).toEqual({ error: 'forbidden' })
  })

  it('invalid for a status list', async () => {
    txWithList({ id: 'l1', ownerId: USER, listType: 'status', projectId: null })
    expect(await createProjectFromList(USER, 'l1')).toMatchObject({ error: 'invalid' })
  })

  it('invalid when the list is already part of a project', async () => {
    txWithList({ id: 'l1', ownerId: USER, listType: 'regular', projectId: 'p9' })
    expect(await createProjectFromList(USER, 'l1')).toMatchObject({ error: 'invalid' })
  })

  it('creates the project and attaches the list atomically', async () => {
    txWithList({ id: 'l1', ownerId: USER, name: 'Career', description: null, color: '#fff', imageUrl: null, listType: 'regular', projectId: null })
    prisma8.answer('Project.create', { id: 'p1' })
    prisma8.answer('Project.first', { id: 'p1', name: 'Career', lists: [{ id: 'l1' }] })
    prisma8.answer('TaskList.updateFirst', { id: 'l1', projectId: 'p1', listType: 'regular' })

    const result = await createProjectFromList(USER, 'l1')
    const [created] = prisma8.calls('Project.create')
    expect(created).toMatchObject({ args: [{ name: 'Career', ownerId: USER }], inTransaction: true })
    const { members } = created.args[0] as { members: (rows: { create: (row: object) => object }) => object }
    expect(members({ create: seat => seat })).toEqual({ userId: USER, role: 'admin' })
    expect(prisma8.calls('TaskList.updateFirst')).toEqual([expect.objectContaining({
      where: [{ id: 'l1' }],
      args: [{ projectId: 'p1', projectJoinedAt: expect.any(Date), goalsProjectId: null, listType: 'regular' }],
      inTransaction: true,
    })])
    if ('project' in result) {
      expect(result.project.id).toBe('p1')
      expect(result.list.projectId).toBe('p1')
    } else {
      throw new Error('expected success')
    }
  })
})
