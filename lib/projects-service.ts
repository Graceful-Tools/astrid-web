/**
 * Shared project-status-board service. Both /api/projects (session auth,
 * web UI) and /api/v1/projects (OAuth, iOS) call into these primitives so
 * the two surfaces stay in lockstep — same seed data, same cascade rules,
 * same response shape (modulo the v1 envelope).
 *
 * Each function performs its DB work inside a transaction; the caller
 * owns auth/scope checks and Redis-invalidation cleanup.
 */

import { Prisma } from '@prisma/client'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { describeMembers } from '@/lib/custom-agents/project-agents'
import { prisma } from '@/lib/prisma'
import { PROJECT_LIST_SELECT } from '@/lib/project-lists'
import { boardPresets } from '@/lib/waiting-rules'
import { offerableBoardPresets } from '@/lib/board-presets'
import { canUseGoalSignals } from '@/lib/goal-signals'
import { addCustomState, addPresetState, renameCustomState, renameBuiltinState, reorderCustomState, removeCustomState, type ReorderDirection } from '@/lib/project-custom-states'
import { isDefaultStatusRole, type StatusState } from '@/lib/task-status'
import { DETACH_TRANSACTION, detachDepartedAgents } from '@/services/departed-member-agents.service'

/** Either the top-level client or a transaction client. */
type PrismaLike = typeof prisma | Prisma.TransactionClient

const safeUserSelect = {
  id: true,
  name: true,
  email: true,
  image: true,
  isAIAgent: true,
} as const

const listInclude = {
  owner: { select: safeUserSelect },
  listMembers: { include: { user: { select: safeUserSelect } } },
}

const projectInclude = {
  owner: { select: safeUserSelect },
  // Old keys from a rename, so the autolinker links `OLD-12` too (AWTD-1024).
  keyAliases: { select: { key: true } },
  members: { include: { user: { select: safeUserSelect } } },
  lists: {
    include: listInclude,
    // No statusOrder key: it was null for every row once Stage D deleted the
    // status lists, so it sorted nothing, and AWTD-853 retired it.
    orderBy: [
      { listType: 'asc' as const },
      { createdAt: 'asc' as const },
    ],
  },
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
  const projects = await prisma.project.findMany({
    where: {
      // A project that only holds a list's goals is not a group, so no project list shows it (ADEV-476).
      goalsOnly: false,
      OR: [
        { ownerId: userId },
        { members: { some: { userId } } },
      ],
    },
    include: projectInclude,
    orderBy: { createdAt: 'desc' },
  })
  // A client puts these people to astrid-core, which has to know whose each agent is (ADEV-1683).
  const described = await describeMembers(projects.flatMap(project => project.members.map(member => member.user)), userId)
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
  return prisma.$transaction(async (tx) => {
    const createdProject = await tx.project.create({
      data: {
        name: input.name,
        description: input.description || null,
        color,
        imageUrl: input.imageUrl || null,
        ...(input.key ? { key: input.key } : {}),
        ownerId: userId,
        members: {
          create: { userId, role: 'admin' },
        },
      },
    })

    return tx.project.findUniqueOrThrow({
      where: { id: createdProject.id },
      include: projectInclude,
    })
  })
}

export type CreateProjectFromListResult =
  | { error: 'list_not_found' }
  | { error: 'forbidden' }
  | { error: 'invalid'; message: string }
  | {
      project: Awaited<ReturnType<typeof listProjectsForUser>>[number]
      list: Prisma.TaskListGetPayload<Record<string, never>>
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
  return prisma.$transaction(async (tx) => {
    const list = await tx.taskList.findUnique({
      where: { id: listId },
      select: {
        id: true,
        ownerId: true,
        name: true,
        description: true,
        color: true,
        imageUrl: true,
        listType: true,
        projectId: true,
        goalsProjectId: true,
      },
    })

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
        const created = await tx.project.create({
          data: {
            name: list.name,
            description: list.description || null,
            color: list.color || DEFAULT_LIST_COLOR,
            imageUrl: list.imageUrl || null,
            goalsOnly: true,
            ownerId: list.ownerId,
            members: { create: { userId: list.ownerId, role: 'admin' } },
          },
        })
        const linked = await tx.taskList.updateMany({
          where: { id: listId, goalsProjectId: null, projectId: null },
          data: { goalsProjectId: created.id },
        })
        if (linked.count === 0) {
          await tx.project.delete({ where: { id: created.id } })
          const winner = await tx.taskList.findUniqueOrThrow({ where: { id: listId }, select: { goalsProjectId: true } })
          projectId = winner.goalsProjectId as string
        } else {
          projectId = created.id
        }
      }
      const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, include: projectInclude })
      const unchanged = await tx.taskList.findUniqueOrThrow({ where: { id: listId } })
      return { project, list: unchanged }
    }

    if (list.goalsProjectId) {
      // Turning the board on adopts the project the goals already live in, so they carry over.
      projectId = list.goalsProjectId
      await tx.project.update({
        where: { id: projectId },
        data: { goalsOnly: false, ...(options.key ? { key: options.key } : {}) },
      })
    } else {
      projectId = (
        await tx.project.create({
          data: {
            name: list.name,
            description: list.description || null,
            color: list.color || DEFAULT_LIST_COLOR,
            imageUrl: list.imageUrl || null,
            ...(options.key ? { key: options.key } : {}),
            ownerId: userId,
            members: { create: { userId, role: 'admin' } },
          },
        })
      ).id
    }
    const created = { id: projectId }

    const updatedList = await tx.taskList.update({
      where: { id: listId },
      data: { projectId: created.id, projectJoinedAt: new Date(), goalsProjectId: null, listType: 'regular' },
    })

    const project = await tx.project.findUniqueOrThrow({
      where: { id: created.id },
      include: projectInclude,
    })

    return { project, list: updatedList }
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
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      members: true,
      lists: { select: PROJECT_LIST_SELECT },
    },
  })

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

  const detachedAgents = await prisma.$transaction(async (tx) => {
    if (domainListIds.length > 0) {
      await tx.taskList.updateMany({
        where: { id: { in: domainListIds } },
        data: { projectId: null },
      })
    }
    await tx.project.delete({ where: { id: projectId } })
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
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true },
  })
  if (!project) return { error: 'not_found' }
  if (project.ownerId !== userId) return { error: 'forbidden' }
  return { ok: true }
}

export type ProjectAttachAuthorization =
  | { error: 'not_found' }
  | { error: 'forbidden' }
  | { ok: true }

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
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true, members: { where: { userId }, select: { userId: true } } },
  })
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
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true, members: { where: { userId }, select: { userId: true, role: true } } },
  })
  if (!project) return { error: 'not_found' }
  if (project.ownerId !== userId && !project.members.some(m => m.role === 'admin')) return { error: 'forbidden' }
  return { ok: true }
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

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { customStates: true },
  })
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

  await prisma.project.update({
    where: { id: projectId },
    data: { customStates: write.states as unknown as Prisma.InputJsonValue },
  })

  return { state: write.state, userIdsToInvalidate: new Set<string>([userId]) }
}

/** Add an optional preset column (R7: `testing`) to a board. Same result shape as {@link addUserStatus}. */
export async function addUserPresetStatus(
  userId: string,
  role: string,
  projectId: string,
): Promise<AddUserStatusResult> {
  if (!projectId) return { error: 'invalid', message: 'A status must belong to a board' }
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { customStates: true, ownerId: true } })
  if (!project) return { error: 'invalid', message: 'Board not found' }
  // Which presets the board may still add is astrid-core's answer (R7), narrowed by the goal-signals
  // gate for the board's project: Pending results is offered only while it is on (ADEV-279).
  const goalSignalsOn = await canUseGoalSignals(project.ownerId)
  const write = addPresetState(project.customStates, role, offerableBoardPresets(boardPresets(project.customStates), goalSignalsOn))
  if ('error' in write) return { error: write.error === 'duplicate' ? 'duplicate' : 'invalid', message: write.message }
  await prisma.project.update({
    where: { id: projectId },
    data: { customStates: write.states as unknown as Prisma.InputJsonValue },
  })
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

  const projects = await prisma.project.findMany({
    where: { id: { in: ids } },
    select: { ownerId: true, members: { select: { userId: true } } },
  })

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

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { customStates: true },
  })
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

  await prisma.project.update({
    where: { id: projectId },
    data: { customStates: write.states as unknown as Prisma.InputJsonValue },
  })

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

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { customStates: true },
  })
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

  await prisma.project.update({
    where: { id: projectId },
    data: { customStates: write.states as unknown as Prisma.InputJsonValue },
  })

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

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { customStates: true, lists: { select: { id: true } } },
  })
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

  const onBoard = { lists: { some: { id: { in: project.lists.map(l => l.id) } } } }
  await prisma.$transaction([
    // Clear the role on tasks that were in this column. Task has no `listId` —
    // filtering on it made Prisma reject this transaction on every call, so a
    // status could never be deleted (AWTD-1090).
    prisma.task.updateMany({
      where: { ...onBoard, statusRole: role },
      data: { statusRole: null },
    }),
    // A done task remembers the lane it left; reopening must not restore a
    // column that no longer exists.
    prisma.task.updateMany({
      where: { ...onBoard, statusRoleBeforeDone: role },
      data: { statusRoleBeforeDone: null },
    }),
    // Remove the state from the board config.
    prisma.project.update({
      where: { id: projectId },
      data: { customStates: write.states as unknown as Prisma.InputJsonValue },
    }),
  ])

  return { state: write.state, userIdsToInvalidate: new Set<string>([userId]) }
}
