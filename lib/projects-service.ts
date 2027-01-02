/**
 * Shared project-status-board service. Both /api/projects (session auth,
 * web UI) and /api/v1/projects (OAuth, iOS) call into these primitives so
 * the two surfaces stay in lockstep — same seed data, same cascade rules,
 * same response shape (modulo the v1 envelope).
 *
 * Each function performs its DB work inside a transaction; the caller
 * owns auth/scope checks and Redis-invalidation cleanup.
 */

import type { DefaultModelRow } from '@prisma/orm-postgres/orm-client'
import type { Contract } from '@/generated/prisma8/contract'
import { toJsonColumn } from '@/lib/prisma-values'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { describeMembers } from '@/lib/custom-agents/project-agents'
import { getPrisma8 } from '@/lib/prisma8'
import { inProject } from '@/lib/prisma8-access'
import { projectList, type Models } from '@/lib/prisma8-shapes'
import { prisma8Transaction } from '@/lib/prisma8-transaction'
import { SAFE_USER_NAMES } from '@/lib/user-select'
import { boardPresets } from '@/lib/waiting-rules'
import { offerableBoardPresets } from '@/lib/board-presets'
import { canUseGoalSignals } from '@/lib/goal-signals'
import { addCustomState, addPresetState, renameCustomState, renameBuiltinState, reorderCustomState, removeCustomState, type ReorderDirection } from '@/lib/project-custom-states'
import { isDefaultStatusRole, type StatusState } from '@/lib/task-status'
import { DETACH_TRANSACTION, detachDepartedAgents } from '@/services/departed-member-agents.service'

const models = async (): Promise<Models> => (await getPrisma8()).orm.public

/** A project as the API answers it. */
const fullProject = ({ Project }: Models) => Project
  .include('owner', user => user.select(...SAFE_USER_NAMES))
  // Old keys from a rename, so the autolinker links `OLD-12` too (AWTD-1024).
  .include('keyAliases', aliases => aliases.select('key'))
  .include('members', members => members.include('user', user => user.select(...SAFE_USER_NAMES)))
  .include('lists', lists => lists
    .include('owner', user => user.select(...SAFE_USER_NAMES))
    .include('listMembers', members => members.include('user', user => user.select(...SAFE_USER_NAMES)))
    // No statusOrder key: it was null for every row once Stage D deleted the
    // status lists, so it sorted nothing, and AWTD-853 retired it.
    .orderBy([list => list.listType.asc(), list => list.createdAt.asc()]))

/** A project this transaction has just written. */
async function writtenProject(db: Models, id: string) {
  const project = await fullProject(db).where({ id }).first()
  if (!project) throw new Error(`Project ${id} is gone from the transaction that wrote it`)
  return project
}

/**
 * List every project the user owns or is a member of.
 *
 * Board columns are NOT in this response and no longer need to be: since
 * Stage D (task b7b0c2f5) the three defaults come from `DEFAULT_STATES`
 * config and a board's custom columns from its own `Project.customStates`,
 * so there is nothing per-user left to merge in. This used to fetch the
 * `listType: 'status'` rows and append them to every project's `lists`, and
 * to lazily re-seed them on a plain read — which is why the seeder had to go
 * in the same change as the migration that deleted them.
 */
export async function listProjectsForUser(userId: string) {
  const projects = await fullProject(await models())
    // A project that only holds a list's goals is not a group, so no project list shows it (ADEV-476).
    .where({ goalsOnly: false })
    .where(inProject(userId))
    .orderBy(project => project.createdAt.desc())
    .all()
  // A client puts these people to astrid-core, which has to know whose each agent is (ADEV-1683).
  const described = await describeMembers(projects.flatMap(project => project.members.flatMap(({ user }) => user ?? [])), userId)
  const agentById = new Map(described.flatMap(({ id, agent }) => (agent ? [[id, agent] as const] : [])))
  if (agentById.size === 0) return projects
  return projects.map(project => ({
    ...project,
    members: project.members.map(member => {
      const agent = agentById.get(member.userId)
      return agent ? { ...member, user: { ...member.user, agent } } : member
    }),
  }))
}

export interface CreateProjectInput {
  name: string
  description?: string | null
  color?: string
  imageUrl?: string | null
  /** Owner-chosen, already checked by `checkRequestedProjectKey` (AWTD-1018). */
  key?: string
}

/**
 * Create a project.
 *
 * No status rows are written. A new board gets its Ready / Doing / Waiting
 * columns from `DEFAULT_STATES` config, and Inbox and Done stay virtual —
 * none of the five is a row (task b7b0c2f5). See
 * docs/product/project-status-board.md for the invariants.
 */
export async function createProjectForUser(userId: string, input: CreateProjectInput) {
  const color = input.color || DEFAULT_LIST_COLOR
  return prisma8Transaction(async tx => {
    const created = await tx.orm.public.Project.select('id').create({
      name: input.name,
      description: input.description || null,
      color,
      imageUrl: input.imageUrl || null,
      ...(input.key ? { key: input.key } : {}),
      ownerId: userId,
      members: members => members.create({ userId, role: 'admin' }),
    })
    return writtenProject(tx.orm.public, created.id)
  })
}

export type CreateProjectFromListResult =
  | { error: 'list_not_found' }
  | { error: 'forbidden' }
  | { error: 'invalid'; message: string }
  | {
      project: Awaited<ReturnType<typeof listProjectsForUser>>[number]
      list: DefaultModelRow<Contract, 'TaskList', 'public'>
    }

/**
 * Atomically turn a list into a project board: create the project (copying the
 * list's metadata) AND attach the list, in a single transaction. Replaces the
 * old two-request client flow (create project, then PUT the list) whose middle
 * failure left empty, same-named orphan projects. Idempotent guard: refuses a
 * list that is already part of a project.
 */
export async function createProjectFromList(
  userId: string,
  listId: string,
  options: { key?: string | null; goalsOnly?: boolean } = {},
): Promise<CreateProjectFromListResult> {
  return prisma8Transaction(async tx => {
    const { Project, TaskList } = tx.orm.public
    const list = await TaskList
      .where({ id: listId })
      .select('id', 'ownerId', 'name', 'description', 'color', 'imageUrl', 'listType', 'projectId', 'goalsProjectId')
      .first()

    if (!list) return { error: 'list_not_found' as const }
    // `goalsOnly` is called by goals saves (ADEV-476), which have already checked the person
    // manages the list: a list admin may start its goals, a board is the owner's to turn on.
    if (!options.goalsOnly && list.ownerId !== userId) return { error: 'forbidden' as const }
    if (list.listType === 'status') {
      return { error: 'invalid' as const, message: 'A status list cannot become a board' }
    }
    if (list.projectId) {
      return { error: 'invalid' as const, message: 'This list is already part of a project' }
    }

    let projectId: string
    if (options.goalsOnly) {
      // A concurrent first save finds the project the winner made.
      if (list.goalsProjectId) {
        projectId = list.goalsProjectId
      } else {
        // Not a board and not a group: no key, and the list's own `projectId` stays null, so its
        // view, sidebar entry and task identifiers do not change. Owned by the list's owner, with
        // no one else gets a project role: the list's managers edit the goals through the list.
        const created = await Project.select('id').create({
          name: list.name,
          description: list.description || null,
          color: list.color || DEFAULT_LIST_COLOR,
          imageUrl: list.imageUrl || null,
          goalsOnly: true,
          ownerId: list.ownerId,
          members: members => members.create({ userId: list.ownerId, role: 'admin' }),
        })
        const linked = await TaskList
          .where({ id: listId, goalsProjectId: null, projectId: null })
          .updateAndCount({ goalsProjectId: created.id })
        if (linked === 0) {
          await Project.where({ id: created.id }).deleteAndCount()
          const winner = await TaskList.where({ id: listId }).select('goalsProjectId').first()
          projectId = winner?.goalsProjectId as string
        } else {
          projectId = created.id
        }
      }
      const project = await writtenProject(tx.orm.public, projectId)
      const unchanged = await TaskList.where({ id: listId }).first()
      return unchanged ? { project, list: unchanged } : { error: 'list_not_found' as const }
    }

    if (list.goalsProjectId) {
      // Turning the board on adopts the project the goals already live in, so they carry over.
      projectId = list.goalsProjectId
      await Project
        .where({ id: projectId })
        .updateAndCount({ goalsOnly: false, ...(options.key ? { key: options.key } : {}) })
    } else {
      projectId = (
        await Project.select('id').create({
          name: list.name,
          description: list.description || null,
          color: list.color || DEFAULT_LIST_COLOR,
          imageUrl: list.imageUrl || null,
          ...(options.key ? { key: options.key } : {}),
          ownerId: userId,
          members: members => members.create({ userId, role: 'admin' }),
        })
      ).id
    }

    const updatedList = await TaskList
      .where({ id: listId })
      .updateFirst({ projectId, projectJoinedAt: new Date(), goalsProjectId: null, listType: 'regular' })
    // Deleted since it was read. Throwing takes the new project back with it.
    if (!updatedList) throw new Error(`List ${listId} was deleted before it could become a board`)

    return { project: await writtenProject(tx.orm.public, projectId), list: updatedList }
  })
}

/**
 * Tear down a project: detach its domain (regular) lists, then cascade-delete
 * the project and its status lists. Caller must have already verified that
 * the user owns the project.
 *
 * Returns the detached domain-list ids, the set of users whose list cache
 * should be invalidated, and the agents that lost their seat, for the caller to
 * announce (`announceDetachedAgents`). The project comes with its people and lists as
 * they were, for `announceProjectAccessChange`.
 */
export async function deleteProjectAndDetachLists(projectId: string) {
  const db = await models()
  const project = await db.Project
    .where({ id: projectId })
    .include('members')
    .include('lists', projectList(db))
    .first()

  if (!project) {
    return null
  }

  const domainListIds = project.lists
    .filter((list) => list.listType !== 'status')
    .map((list) => list.id)

  const userIdsToInvalidate = new Set<string>([
    project.ownerId,
    ...project.members.map((member) => member.userId),
  ])

  const detachedAgents = await prisma8Transaction(async tx => {
    if (domainListIds.length > 0) {
      await tx.orm.public.TaskList.where(list => list.id.in(domainListIds)).updateAndCount({ projectId: null })
    }
    const deleted = await tx.orm.public.Project.where({ id: projectId }).deleteAndCount()
    if (deleted === 0) throw new Error(`Project ${projectId} was already deleted`)
    // Whoever saw these lists through the project alone is off them now, and so are their agents (ADEV-1374).
    return detachDepartedAgents(tx, {
      personIds: Array.from(userIdsToInvalidate),
      listIds: project.lists.map((list) => list.id),
      leftProject: Array.from(userIdsToInvalidate),
    })
  }, DETACH_TRANSACTION)

  return { project, detachedListIds: domainListIds, userIdsToInvalidate, detachedAgents }
}

export type AddUserStatusResult =
  | { error: 'invalid'; message: string }
  | { error: 'duplicate'; message: string }
  | {
      /** The state as stored on `Project.customStates` — now the only copy. */
      state: StatusState
      userIdsToInvalidate: Set<string>
    }

export type BoardOwnerAuthorization =
  | { error: 'not_found' }
  | { error: 'forbidden' }
  | { ok: true }

/**
 * Is this user the owner of this board?
 *
 * The four status verbs each take the board id from the caller, so each one
 * has to authorize against THAT board rather than merely against being signed
 * in. That check was written out five times — four in `/api/statuses` and once
 * in `/api/v1/projects/[id]` — which is four opportunities for one of them to
 * drift into `if (!project)` returning 403, or into no check at all.
 *
 * Kept deliberately narrow: it answers the ownership question and nothing
 * else, so a caller that needs the project's data still reads it itself.
 */
export async function authorizeBoardOwner(
  projectId: string,
  userId: string,
): Promise<BoardOwnerAuthorization> {
  const { Project } = await models()
  const project = await Project.where({ id: projectId }).select('ownerId').first()
  if (!project) return { error: 'not_found' }
  if (project.ownerId !== userId) return { error: 'forbidden' }
  return { ok: true }
}

export type ProjectAttachAuthorization =
  | { error: 'not_found' }
  | { error: 'forbidden' }
  | { ok: true }

/** Who owns the project, and this person's own place in it, if they have one. */
async function projectWithSeatOf(projectId: string, userId: string) {
  const { Project } = await models()
  return Project
    .where({ id: projectId })
    .select('ownerId')
    .include('members', members => members.where({ userId }).select('userId', 'role'))
    .first()
}

/**
 * May this user attach a list to this project (AWTD-1540)?
 *
 * Project membership cascades to every list in the project, including its
 * status lists, so writing `projectId` from a request body without this check
 * let anyone pull a stranger's project onto a list they own and read its boards.
 * The project's owner and its members may attach; nobody else.
 */
export async function authorizeProjectAttach(
  projectId: string,
  userId: string,
): Promise<ProjectAttachAuthorization> {
  const project = await projectWithSeatOf(projectId, userId)
  if (!project) return { error: 'not_found' }
  if (project.ownerId !== userId && project.members.length === 0) return { error: 'forbidden' }
  return { ok: true }
}

/**
 * May this user move a list into or out of this project (AWTD-1702)?
 *
 * Stricter than `authorizeProjectAttach`, which only asks for membership. Project
 * membership cascades onto every list in the project, so a plain member who could
 * pull someone's list in (or push one out) would hand the whole project access to
 * it, or take it away. Moving needs the project's **owner or an admin**; the
 * list's own admin/owner check is the caller's, since it has the list loaded.
 * Creating a NEW list in a project stays membership-only: the creator owns it.
 */
export async function authorizeProjectListMove(
  projectId: string,
  userId: string,
): Promise<ProjectAttachAuthorization> {
  const project = await projectWithSeatOf(projectId, userId)
  if (!project) return { error: 'not_found' }
  if (project.ownerId !== userId && !project.members.some(m => m.role === 'admin')) return { error: 'forbidden' }
  return { ok: true }
}

/** A board's stored columns, with its owner. */
async function loadBoard(projectId: string) {
  const { Project } = await models()
  return Project.where({ id: projectId }).select('customStates', 'ownerId').first()
}

/** Store a board's columns. Throws when the board was deleted since it was read. */
async function saveColumns({ Project }: Models, projectId: string, states: object) {
  const saved = await Project.where({ id: projectId }).updateAndCount({ customStates: toJsonColumn(states) })
  if (saved === 0) throw new Error(`Board ${projectId} was deleted before its columns could be saved`)
}

/**
 * Add a custom status column to a board (board sub-task #5).
 *
 * **Scoped to the project, not to the user** (task 109d8a91): a custom state
 * belongs to one board and must not leak onto another. The three default
 * roles are config, shared by every board, and are not stored anywhere.
 *
 * Writes `Project.customStates` and nothing else. Until Stage D
 * (task b7b0c2f5) this also wrote a `listType: 'status'` TaskList alongside
 * it, because the board rendered its columns from those rows; the rows are
 * deleted now and the board reads `customStates` directly, so the second
 * write would recreate exactly what the migration removed.
 *
 * Rename and reorder are NOT here — see `renameCustomState` in
 * lib/project-custom-states.ts, which has no route yet.
 */
export async function addUserStatus(
  userId: string,
  name: string,
  projectId: string,
): Promise<AddUserStatusResult> {
  const trimmed = name.trim()
  if (!trimmed) {
    return { error: 'invalid', message: 'Status name cannot be empty' }
  }
  if (trimmed.length > 40) {
    return { error: 'invalid', message: 'Status name is too long (40 characters max)' }
  }
  if (!projectId) {
    // A custom state is stored ON the board. Without one there is nowhere to
    // put it — fail loudly rather than writing an inert status.
    return { error: 'invalid', message: 'A status must belong to a board' }
  }

  const project = await loadBoard(projectId)
  if (!project) {
    return { error: 'invalid', message: 'Board not found' }
  }

  // Name clashes — with another custom column, and with a built-in whose name
  // is config rather than data — are both `validateName`'s job inside
  // `addCustomState`. Custom roles are namespaced `custom-*`, so a role can
  // only collide with another custom one, and those all live in `customStates`.
  const write = addCustomState(project.customStates, trimmed)
  if ('error' in write) {
    // `reserved` has no wire code of its own; it is a bad request like any
    // other malformed name, and the route maps `invalid` to 400.
    return {
      error: write.error === 'duplicate' ? 'duplicate' : 'invalid',
      message: write.message,
    }
  }

  await saveColumns(await models(), projectId, write.states)

  return { state: write.state, userIdsToInvalidate: new Set<string>([userId]) }
}

/** Add an optional preset column (R7: `testing`) to a board. Same result shape as {@link addUserStatus}. */
export async function addUserPresetStatus(
  userId: string,
  role: string,
  projectId: string,
): Promise<AddUserStatusResult> {
  if (!projectId) return { error: 'invalid', message: 'A status must belong to a board' }
  const project = await loadBoard(projectId)
  if (!project) return { error: 'invalid', message: 'Board not found' }
  // Which presets the board may still add is astrid-core's answer (R7), narrowed by the goal-signals
  // gate for the board's project: Pending results is offered only while it is on (ADEV-279).
  const goalSignalsOn = await canUseGoalSignals(project.ownerId)
  const write = addPresetState(project.customStates, role, offerableBoardPresets(boardPresets(project.customStates), goalSignalsOn))
  if ('error' in write) return { error: write.error === 'duplicate' ? 'duplicate' : 'invalid', message: write.message }
  await saveColumns(await models(), projectId, write.states)
  return { state: write.state, userIdsToInvalidate: new Set<string>([userId]) }
}

/**
 * Collect every user whose list visibility depends on the given projects'
 * membership — the project owner and all project members. Used to invalidate
 * cached list sets when a list is attached to / detached from a project
 * outside `attachListToProject` (e.g. iOS's PUT /api/v1/lists/:id with a
 * changed projectId). Pure read — the caller performs the cache eviction.
 */
export async function collectProjectMemberUserIds(
  projectIds: Array<string | null | undefined>,
): Promise<string[]> {
  const ids = projectIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
  if (ids.length === 0) return []

  const { Project } = await models()
  const projects = await Project
    .where(project => project.id.in(ids))
    .select('ownerId')
    .include('members', members => members.select('userId'))
    .all()

  const userIds = new Set<string>()
  for (const project of projects) {
    userIds.add(project.ownerId)
    project.members.forEach((member) => userIds.add(member.userId))
  }
  return Array.from(userIds)
}

export type RenameUserStatusResult =
  | { error: 'invalid'; message: string }
  | { error: 'duplicate'; message: string }
  | { error: 'not_found'; message: string }
  | { state: StatusState; userIdsToInvalidate: Set<string> }

/**
 * Rename a board's CUSTOM status column.
 *
 * Rename used to be a `PUT /api/v1/lists/[id]` on the row backing the column.
 * Stage D (task b7b0c2f5) deleted the rows, so this is where a rename lives
 * now — against `Project.customStates`, the only durable copy.
 *
 * The three defaults are NOT renameable here, and deliberately: they are
 * `DEFAULT_STATES` config shared by every board and every user, so there is
 * nowhere per-board to put a new name. Renaming one used to work; no
 * production board had ever done it. Tracked separately.
 *
 * The role is preserved across a rename — see `renameCustomState`. Minting a
 * fresh one would orphan every task carrying the old role.
 */
export async function renameUserStatus(
  userId: string,
  role: string,
  name: string,
  projectId: string,
): Promise<RenameUserStatusResult> {
  if (!projectId) {
    return { error: 'invalid', message: 'A status must belong to a board' }
  }

  const project = await loadBoard(projectId)
  if (!project) {
    return { error: 'not_found', message: 'Board not found' }
  }

  // Dispatch to the right writer: defaults are stored as per-board overrides,
  // custom states live as regular entries in the same JSON column.
  const write = isDefaultStatusRole(role)
    ? renameBuiltinState(project.customStates, role, name)
    : renameCustomState(project.customStates, role, name)
  if ('error' in write) {
    if (write.error === 'not-found') {
      return { error: 'not_found', message: write.message }
    }
    return {
      error: write.error === 'duplicate' ? 'duplicate' : 'invalid',
      message: write.message,
    }
  }

  await saveColumns(await models(), projectId, write.states)

  return { state: write.state, userIdsToInvalidate: new Set<string>([userId]) }
}

export type ReorderUserStatusResult =
  | { error: 'invalid'; message: string }
  | { error: 'not_found'; message: string }
  | { state: StatusState; userIdsToInvalidate: Set<string> }

/** Move a custom board-status column one slot up or down. */
export async function reorderUserStatus(
  userId: string,
  role: string,
  direction: ReorderDirection,
  projectId: string,
): Promise<ReorderUserStatusResult> {
  if (!projectId) {
    return { error: 'invalid', message: 'A status must belong to a board' }
  }

  const project = await loadBoard(projectId)
  if (!project) {
    return { error: 'not_found', message: 'Board not found' }
  }

  const write = reorderCustomState(project.customStates, role, direction)
  if ('error' in write) {
    if (write.error === 'not-found') {
      return { error: 'not_found', message: write.message }
    }
    return { error: 'invalid', message: write.message }
  }

  await saveColumns(await models(), projectId, write.states)

  return { state: write.state, userIdsToInvalidate: new Set<string>([userId]) }
}

export type RemoveUserStatusResult =
  | { error: 'invalid'; message: string }
  | { error: 'not_found'; message: string }
  | { state: StatusState; userIdsToInvalidate: Set<string> }

/**
 * Delete a custom board-status column.
 *
 * Clears `statusRole` on every task that was in the column so those tasks fall
 * back to Inbox rather than vanishing from the board.
 */
export async function removeUserStatus(
  userId: string,
  role: string,
  projectId: string,
): Promise<RemoveUserStatusResult> {
  if (!projectId) {
    return { error: 'invalid', message: 'A status must belong to a board' }
  }

  const project = await loadBoard(projectId)
  if (!project) {
    return { error: 'not_found', message: 'Board not found' }
  }

  const write = removeCustomState(project.customStates, role)
  if ('error' in write) {
    if (write.error === 'not-found') {
      return { error: 'not_found', message: write.message }
    }
    return { error: 'invalid', message: write.message }
  }

  await prisma8Transaction(async tx => {
    // Clear the role on tasks that were in this column. Task has no `listId`: a task is on the
    // board through its lists (AWTD-1090).
    await tx.orm.public.Task
      .where({ statusRole: role }).where(task => task.lists.some({ projectId })).updateAndCount({ statusRole: null })
    // A done task remembers the lane it left; reopening must not restore a
    // column that no longer exists.
    await tx.orm.public.Task
      .where({ statusRoleBeforeDone: role }).where(task => task.lists.some({ projectId }))
      .updateAndCount({ statusRoleBeforeDone: null })
    // Remove the state from the board config.
    await saveColumns(tx.orm.public, projectId, write.states)
  })

  return { state: write.state, userIdsToInvalidate: new Set<string>([userId]) }
}
