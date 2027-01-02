/**
 * Reading and storing a project's goals and guardrails (ADEV-179).
 *
 * Shared by app/api/v1/projects/[id]/goals, app/api/v1/lists/[id]/goals, the agent payloads and the
 * agent queue, so each keeps only its own envelope. The shape and its rules are lib/goals-guardrails.ts.
 *
 * Who may do what:
 * - **Read:** everyone working in the project: its owner, its members, and anyone with an explicit
 *   role on one of its lists (agents included, since they are list members). The goals exist to be
 *   read by whoever does the work.
 * - **Write:** the project's owner or an admin (`canUserManageProject`), never an agent. Guardrails
 *   bound what agents do, so an agent cannot rewrite its own. An agent that infers goals proposes
 *   them to a person (a Decision), who saves them.
 */
import { toJsonColumn } from '@/lib/prisma-values'
import { getPrisma8 } from '@/lib/prisma8'
import { projectAccessWithGoals } from '@/lib/prisma8-shapes'
import { prisma8Transaction } from '@/lib/prisma8-transaction'
import { createProjectFromList } from '@/lib/projects-service'
import { canUserManageList, canUserManageProject, getUserRoleInProject, hasExplicitListRole } from '@/lib/list-permissions'
import { getListMemberIds } from '@/lib/list-member-utils'
import {
  EMPTY_GOALS_AND_GUARDRAILS,
  hasGoalsOrGuardrails,
  parseGoalsAndGuardrails,
  storedGoalsAndGuardrails,
  isMetricState,
  withMeasurement,
  withState,
  type MetricState,
  type GoalMeasurementSource,
  type GoalMetric,
  type GoalsAndGuardrails,
  type ProjectGoal,
} from '@/lib/goals-guardrails'

export type GoalsResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404; error: string }

export interface ProjectGoalsView {
  projectId: string
  projectName: string
  goals: GoalsAndGuardrails['goals']
  guardrails: GoalsAndGuardrails['guardrails']
  canEdit: boolean
  /** Tasks whose work report named each goal (`GOAL: <id>`, ADEV-182): `{ [goalId]: taskCount }`. */
  workByGoal?: Record<string, number>
}

export interface ListGoalsView extends Omit<ProjectGoalsView, 'projectId' | 'projectName'> {
  listId: string
  /** Null when the list is in no project: then there is nothing stated, and nothing to edit. */
  projectId: string | null
  projectName: string | null
}

/** For a save whose project was deleted after it was read. */
const PROJECT_GONE = { ok: false, status: 404, error: 'Project not found' } as const

type LoadedProject = NonNullable<Awaited<ReturnType<typeof loadProject>>>

async function loadProject(projectId: string) {
  const db = await getPrisma8()
  return db.orm.public.Project
    .where({ id: projectId })
    .select('id', 'name', 'ownerId', 'goalsAndGuardrails')
    .include('members', members => members.select('userId', 'role'))
    .include('lists', lists => lists.select('id', 'ownerId').include('listMembers', members => members.select('userId')))
    // Lists in no project whose goals live here (ADEV-476).
    .include('goalsLists', lists => lists.select('id', 'ownerId').include('listMembers', members => members.select('userId')))
    .first()
}

/** The project's owner and members, and the people on its lists. */
function worksInProject(project: LoadedProject, userId: string): boolean {
  if (getUserRoleInProject({ id: userId }, project)) return true
  // The project's own people were asked just above; these are the lists' seats.
  return [...project.lists, ...(project.goalsLists ?? [])].some(list => getListMemberIds({ ...list, project: null }).includes(userId))
}

function projectView(project: LoadedProject, userId: string, value?: GoalsAndGuardrails): ProjectGoalsView {
  const stated = value ?? storedGoalsAndGuardrails(project.goalsAndGuardrails)
  return {
    projectId: project.id,
    projectName: project.name,
    goals: stated.goals,
    guardrails: stated.guardrails,
    canEdit: canUserManageProject({ id: userId }, project),
  }
}

/**
 * How many tasks of the project serve each goal (ADEV-271): tasks linked to it directly (a person,
 * an agent, or a `GOAL: <id>` work report, which writes a `source: report` link) and tasks on a list
 * linked to it. A task counts once per goal however it is linked.
 */
async function workByGoal(projectId: string, goalIds: string[]): Promise<Record<string, number>> {
  if (!goalIds.length) return {}
  const db = await getPrisma8()
  const links = await db.orm.public.GoalLink
    .where({ projectId })
    .where(link => link.goalId.in(goalIds))
    .select('goalId', 'taskId', 'listId')
    .all()
  const tasksByGoal = new Map<string, Set<string>>()
  const add = (goalId: string, taskId: string) => {
    if (!tasksByGoal.has(goalId)) tasksByGoal.set(goalId, new Set())
    tasksByGoal.get(goalId)!.add(taskId)
  }
  for (const link of links) if (link.taskId) add(link.goalId, link.taskId)
  const listLinks = links.filter(link => link.listId)
  if (listLinks.length) {
    const linkedListIds = [...new Set(listLinks.map(l => l.listId!))]
    const tasks = await db.orm.public.Task
      .where(task => task.lists.some(list => list.id.in(linkedListIds)))
      .select('id')
      .include('lists', lists => lists.select('id'))
      .limit(5000)
      .all()
    for (const link of listLinks) {
      for (const task of tasks) if (task.lists.some(l => l.id === link.listId)) add(link.goalId, task.id)
    }
  }
  return Object.fromEntries([...tasksByGoal].map(([id, tasks]) => [id, tasks.size]))
}

/**
 * The project and its stated goals for anyone working in it, or a 404 result (never a 403, so the
 * caller cannot probe which projects exist). Shared with the decisions service (ADEV-180).
 */
export async function loadProjectForMember(
  projectId: string,
  userId: string,
): Promise<GoalsResult<{ project: LoadedProject; stated: GoalsAndGuardrails }>> {
  const project = await loadProject(projectId)
  if (!project || !worksInProject(project, userId)) return { ok: false, status: 404, error: 'Project not found' }
  return { ok: true, value: { project, stated: storedGoalsAndGuardrails(project.goalsAndGuardrails) } }
}

export async function getProjectGoals(projectId: string, userId: string): Promise<GoalsResult<ProjectGoalsView>> {
  const project = await loadProject(projectId)
  // 404 rather than 403 for a project the caller has no part in, so the route does not confirm it exists.
  if (!project || !worksInProject(project, userId)) return { ok: false, status: 404, error: 'Project not found' }
  const view = projectView(project, userId)
  return { ok: true, value: { ...view, workByGoal: await workByGoal(projectId, view.goals.map(g => g.id)) } }
}

/**
 * Record a goal's new `current` value (ADEV-182). Unlike the statement itself, this is open to
 * everyone working in the project, agents and scripts included: moving the number is the point of
 * the work, and each change keeps who and when (and the task, if given) in the goal's history.
 * `by` is the agent mailbox or user id the change is signed with.
 */
export async function recordGoalMeasurement(
  projectId: string,
  userId: string,
  goalId: string,
  body: unknown,
  by: string,
  source: GoalMeasurementSource = 'human',
): Promise<GoalsResult<ProjectGoalsView>> {
  const project = await loadProject(projectId)
  if (!project || !worksInProject(project, userId)) return { ok: false, status: 404, error: 'Project not found' }
  const input = (body && typeof body === 'object' ? body : {}) as {
    current?: unknown
    value?: unknown
    state?: unknown
    unit?: unknown
    at?: unknown
    externalId?: unknown
    taskId?: unknown
  }
  const taskId = typeof input.taskId === 'string' && input.taskId.trim() ? input.taskId.trim() : undefined
  const stored = storedGoalsAndGuardrails(project.goalsAndGuardrails)
  const goal = stored.goals.find(g => g.id === goalId)
  if (!goal) return { ok: false, status: 404, error: 'Goal not found' }

  let text: string
  let num: number | undefined
  let at = new Date()
  let externalId: string | undefined
  let readingSource = source
  let state: MetricState | undefined
  if (input.state !== undefined) {
    // A source that answers ok / breached instead of a number (ADEV-445).
    if (!isMetricState(input.state)) return { ok: false, status: 400, error: 'Send { state: "ok" | "breached" }' }
    if (input.value !== undefined) return { ok: false, status: 400, error: 'Send { value } or { state }, not both' }
    if (!goal.metric) return { ok: false, status: 400, error: 'This goal has no metric to hold a state; link a measurement source first' }
    state = input.state
    text = state
    if (input.at !== undefined) {
      const parsedAt = typeof input.at === 'string' ? new Date(input.at) : null
      if (!parsedAt || Number.isNaN(parsedAt.getTime())) return { ok: false, status: 400, error: '`at` is an ISO timestamp' }
      at = parsedAt
    }
    if (input.externalId !== undefined) {
      if (typeof input.externalId !== 'string' || !input.externalId.trim()) return { ok: false, status: 400, error: '`externalId` is a non-empty string' }
      externalId = input.externalId.trim().slice(0, 120)
      if (goal.history?.some(m => m.externalId === externalId)) return { ok: true, value: projectView(project, userId, stored) }
    }
    if (readingSource === 'human') readingSource = 'push'
  } else if (input.value !== undefined) {
    // A numeric reading, usually pushed by a script or a metrics service (ADEV-270).
    const n = typeof input.value === 'string' && input.value.trim() ? Number(input.value) : input.value
    if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, status: 400, error: 'Send { value: <number> }' }
    num = n
    const unit = typeof input.unit === 'string' && input.unit.trim() ? input.unit.trim() : goal.metric?.unit
    text = `${n}${unit ? (/^[%°]/.test(unit) ? '' : ' ') + unit : ''}`
    if (input.at !== undefined) {
      const parsedAt = typeof input.at === 'string' ? new Date(input.at) : null
      if (!parsedAt || Number.isNaN(parsedAt.getTime())) return { ok: false, status: 400, error: '`at` is an ISO timestamp' }
      at = parsedAt
    }
    if (input.externalId !== undefined) {
      if (typeof input.externalId !== 'string' || !input.externalId.trim()) return { ok: false, status: 400, error: '`externalId` is a non-empty string' }
      externalId = input.externalId.trim().slice(0, 120)
      // A repeat of a reading already kept changes nothing.
      if (goal.history?.some(m => m.externalId === externalId)) return { ok: true, value: projectView(project, userId, stored) }
    }
    if (readingSource === 'human') readingSource = 'push'
  } else if (typeof input.current === 'string' && input.current.trim()) {
    text = input.current
  } else {
    return { ok: false, status: 400, error: 'Send { current: "<value>" } or { value: <number> }' }
  }
  const value: GoalsAndGuardrails = {
    ...stored,
    goals: stored.goals.map(g =>
      g.id !== goalId
        ? g
        : state
          ? withState(g, state, by, at, taskId, { source: readingSource, externalId })
          : withMeasurement(g, text, by, at, taskId, { num, source: readingSource, externalId }),
    ),
  }
  const db = await getPrisma8()
  const saved = await db.orm.public.Project.where({ id: projectId }).select('id').updateFirst({ goalsAndGuardrails: toJsonColumn(value) })
  return saved ? { ok: true, value: projectView(project, userId, value) } : PROJECT_GONE
}

/**
 * Write a pulled reading onto every metric guardrail bound to that source and key (ADEV-277). The
 * poll job calls this beside `recordGoalMeasurement`, with no user: the reading is the server's.
 * A reading older than the one stored is ignored. Returns how many guardrails it updated.
 */
export async function recordGuardrailReading(
  projectId: string,
  source: { connectorId: string; metricKey: string },
  reading: { value: number; at: Date } | { state: MetricState; at: Date },
): Promise<number> {
  const { Project } = (await getPrisma8()).orm.public
  const project = await Project.where({ id: projectId }).select('goalsAndGuardrails').first()
  if (!project) return 0
  const stored = storedGoalsAndGuardrails(project.goalsAndGuardrails)
  let updated = 0
  const guardrails = stored.guardrails.map(rail => {
    const check = rail.check
    if (check?.type !== 'metric' || check.source.connectorId !== source.connectorId || check.source.metricKey !== source.metricKey) return rail
    const seen = check.measuredAt ? Date.parse(check.measuredAt) : NaN
    if (!Number.isNaN(seen) && seen > reading.at.getTime()) return rail
    updated++
    // A number and a state never stand together: the newer reading replaces the other kind (ADEV-445).
    const { current: _c, state: _s, ...kept } = check
    const measuredAt = reading.at.toISOString()
    return { ...rail, check: { ...kept, ...('state' in reading ? { state: reading.state } : { current: reading.value }), measuredAt } }
  })
  if (!updated) return 0
  const saved = await Project
    .where({ id: projectId })
    .select('id')
    .updateFirst({ goalsAndGuardrails: toJsonColumn({ ...stored, guardrails }) })
  return saved ? updated : 0
}

/** A submitted metric with the server-written reading (`current`, `measuredAt`) carried over from the stored one. */
function mergeMetric(submitted: GoalMetric, stored: GoalMetric | undefined): GoalMetric {
  const { current: _c, state: _s, measuredAt: _m, ...rest } = submitted
  return {
    ...rest,
    ...(stored?.current !== undefined ? { current: stored.current } : {}),
    ...(stored?.state ? { state: stored.state } : {}),
    ...(stored?.measuredAt ? { measuredAt: stored.measuredAt } : {}),
  }
}

/** `{ goals, guardrails }` replaces what is stored; both empty (or `null`) clears it. */
export async function setProjectGoals(projectId: string, userId: string, body: unknown): Promise<GoalsResult<ProjectGoalsView>> {
  const project = await loadProject(projectId)
  if (!project || !worksInProject(project, userId)) return { ok: false, status: 404, error: 'Project not found' }
  if (!canUserManageProject({ id: userId }, project)) {
    return { ok: false, status: 403, error: 'Only the project owner or an admin can change its goals and guardrails' }
  }
  return storeProjectGoals(project, userId, body)
}

/** The project's goals, replaced. The caller has already decided `userId` may change them. */
async function storeProjectGoals(project: LoadedProject, userId: string, body: unknown): Promise<GoalsResult<ProjectGoalsView>> {
  const projectId = project.id
  if (body === undefined || (body !== null && (typeof body !== 'object' || Array.isArray(body)))) {
    return { ok: false, status: 400, error: 'Send { goals, guardrails }, or null to clear them' }
  }
  const parsed = parseGoalsAndGuardrails(body)
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  // History is the server's: carry over what is stored, and record a `current` the editor changed.
  const stored = storedGoalsAndGuardrails(project.goalsAndGuardrails)
  const now = new Date()
  const value: GoalsAndGuardrails = {
    ...parsed.value,
    goals: parsed.value.goals.map(goal => {
      const before = stored.goals.find(g => g.id === goal.id)
      const { history: _submitted, metric: submittedMetric, ...rest } = goal
      // Preserve on omit: only an explicit `null` clears the stored metric. `current` and `measuredAt`
      // are the server's, so an editor's copy of them never overwrites the stored reading.
      const nextMetric =
        submittedMetric === null
          ? undefined
          : submittedMetric === undefined
            ? before?.metric ?? undefined
            : mergeMetric(submittedMetric, before?.metric ?? undefined)
      const withMetric: ProjectGoal = nextMetric ? { ...rest, metric: nextMetric } : rest
      const kept: ProjectGoal = before?.history ? { ...withMetric, history: before.history } : withMetric
      return goal.current && goal.current !== before?.current ? withMeasurement({ ...kept, current: before?.current }, goal.current, userId, now) : kept
    }),
  }
  // A metric check's reading is the server's too: carry it over while it still reads the same source.
  value.guardrails = value.guardrails.map(rail => {
    const check = rail.check
    if (check?.type !== 'metric') return rail
    const { current: _c, state: _s, measuredAt: _m, ...rest } = check
    const before = stored.guardrails.find(r => r.id === rail.id)?.check
    const same = before?.type === 'metric' && before.source.connectorId === check.source.connectorId && before.source.metricKey === check.source.metricKey
    return {
      ...rail,
      check: {
        ...rest,
        ...(same && before.current !== undefined ? { current: before.current } : {}),
        ...(same && before.state ? { state: before.state } : {}),
        ...(same && before.measuredAt ? { measuredAt: before.measuredAt } : {}),
      },
    }
  })
  // Links to a goal the project no longer states go in the same transaction (ADEV-271).
  const saved = await prisma8Transaction(async tx => {
    const row = await tx.orm.public.Project
      .where({ id: projectId })
      .select('id')
      // Nothing stated is SQL NULL, never a stored empty object.
      .updateFirst({ goalsAndGuardrails: hasGoalsOrGuardrails(value) ? toJsonColumn(value) : null })
    await tx.orm.public.GoalLink
      .where({ projectId })
      .where(link => link.goalId.notIn(value.goals.map(g => g.id)))
      .deleteAndCount()
    return row
  })
  return saved ? { ok: true, value: projectView(project, userId, value) } : PROJECT_GONE
}

async function loadList(listId: string) {
  const { orm: { public: models } } = await getPrisma8()
  return models.TaskList
    .where({ id: listId })
    .select('id', 'ownerId', 'privacy', 'publicListType', 'listType', 'isVirtual', 'projectId')
    .include('listMembers', members => members.select('userId', 'role'))
    .include('project', projectAccessWithGoals(models))
    .include('goalsProject', projectAccessWithGoals(models))
    .first()
}

/** The goals of the project a list is in, for anyone with a role on the list. */
export async function getListGoals(listId: string, userId: string): Promise<GoalsResult<ListGoalsView>> {
  const list = await loadList(listId)
  if (!list || !hasExplicitListRole({ id: userId }, list as never)) return { ok: false, status: 404, error: 'List not found' }
  // The list's own project, else the quiet one that only holds its goals (ADEV-476).
  const project = list.project ?? list.goalsProject
  const stated = project ? storedGoalsAndGuardrails(project.goalsAndGuardrails) : EMPTY_GOALS_AND_GUARDRAILS
  return {
    ok: true,
    value: {
      listId: list.id,
      projectId: project?.id ?? null,
      projectName: project?.name ?? null,
      goals: stated.goals,
      guardrails: stated.guardrails,
      // A list with no project yet is edited by whoever manages the list: saving creates its project.
      // A list's own project is a group's: its managers edit it. Only the quiet project, or none yet, is the list's to edit.
      canEdit: list.project ? canUserManageProject({ id: userId }, list.project as never) : canUserManageList({ id: userId }, list as never),
    },
  }
}

/**
 * Replace a list's goals and guardrails, from the list (ADEV-476). A list in a project edits that
 * project's goals; a list in none gets a project of its own the first time something is stated,
 * flagged `goalsOnly` so it is neither a board nor a group (`createProjectFromList`). Who may:
 * whoever manages the list; for a list in a project, whoever manages the project. Saving nothing on a list with no project creates nothing.
 */
export async function setListGoals(listId: string, userId: string, body: unknown): Promise<GoalsResult<ListGoalsView>> {
  const list = await loadList(listId)
  if (!list || !hasExplicitListRole({ id: userId }, list as never)) return { ok: false, status: 404, error: 'List not found' }
  if (!canUserManageList({ id: userId }, list as never)) {
    return { ok: false, status: 403, error: 'Only a list owner or admin can change its goals and guardrails' }
  }
  if (list.isVirtual || list.listType === 'status') {
    return { ok: false, status: 400, error: 'This kind of list cannot hold goals and guardrails' }
  }
  // A group's goals are shared by every list in it: changing them takes the project's own permission.
  if (list.project && !canUserManageProject({ id: userId }, list.project as never)) {
    return { ok: false, status: 403, error: 'Only the project owner or an admin can change its goals and guardrails' }
  }
  let projectId = list.project?.id ?? list.goalsProject?.id ?? null
  if (!projectId) {
    // Validate before creating anything, so a refused body never leaves a project behind.
    const parsed = body === null ? null : parseGoalsAndGuardrails(body)
    if (parsed && !parsed.ok) return { ok: false, status: 400, error: parsed.error }
    if (!parsed || !hasGoalsOrGuardrails(parsed.value)) return getListGoals(listId, userId)
    // The one way a project is made from a list (lib/projects-service.ts), in its quiet form.
    const created = await createProjectFromList(userId, listId, { goalsOnly: true })
    if ('error' in created) return { ok: false, status: created.error === 'list_not_found' ? 404 : 400, error: 'message' in created ? created.message : 'List not found' }
    projectId = created.project.id
  }
  const project = await loadProject(projectId)
  if (!project) return { ok: false, status: 404, error: 'Project not found' }
  const stored = await storeProjectGoals(project, userId, body)
  if (!stored.ok) return stored
  return getListGoals(listId, userId)
}

export interface ProjectGoalsForAgent {
  projectId: string
  projectName: string
  value: GoalsAndGuardrails
  /** Which of the asked-for lists are in this project, in the order asked (ADEV-190). */
  listIds: string[]
}

/**
 * The stated goals of the projects these lists are in, one entry per project, for agent payloads.
 * Projects with nothing stated are left out. The caller has already decided the agent may see the
 * lists (they hold its tasks), so this does no permission check of its own.
 */
export async function goalsForLists(listIds: string[]): Promise<ProjectGoalsForAgent[]> {
  const ids = [...new Set(listIds.filter(Boolean))]
  if (!ids.length) return []
  const db = await getPrisma8()
  const { or } = await import('@prisma/orm-postgres/orm-client')
  const lists = await db.orm.public.TaskList
    .where(list => list.id.in(ids))
    .where(list => or(list.projectId.isNotNull(), list.goalsProjectId.isNotNull()))
    .select('id')
    .include('project', project => project.select('id', 'name', 'goalsAndGuardrails'))
    .include('goalsProject', project => project.select('id', 'name', 'goalsAndGuardrails'))
    .all()
  const projectOfList = new Map(lists.map(list => [list.id, list.project ?? list.goalsProject]))
  const byProject = new Map<string, ProjectGoalsForAgent>()
  for (const listId of ids) {
    const project = projectOfList.get(listId)
    if (!project) continue
    const known = byProject.get(project.id)
    if (known) {
      known.listIds.push(listId)
      continue
    }
    const value = storedGoalsAndGuardrails(project.goalsAndGuardrails)
    if (hasGoalsOrGuardrails(value)) byProject.set(project.id, { projectId: project.id, projectName: project.name, value, listIds: [listId] })
  }
  return [...byProject.values()]
}
