/**
 * Who is on a list and whose agent is this, as conditions for a Prisma 8 query (ADEV-1770).
 *
 *   db.orm.public.TaskList.where(onList(userId)).all()
 *   db.orm.public.Task.where(task => task.lists.some(onList(userId))).all()
 *
 * Each is the twin of a Prisma 7 `where` that other code still uses, and must match the same rows:
 * change both. tests/integration/postgres/access-on-prisma8-adev-1770.test.ts holds them together.
 *
 * These decide who can see what, so every id is required and none may pass through `.with(…)` or
 * `optionalFilters`: a condition that is skipped matches everybody's rows.
 */
import type { ModelAccessor, ModelCallbackTools } from '@prisma/orm-postgres/orm-client'
import type { Contract } from '@/generated/prisma8/contract'
import { PERSONAL_AGENT_TYPE } from '@/lib/custom-agents/personal-agent'

type Row<Model extends string> = ModelAccessor<Contract, Model, 'public'>
type Tools<Model extends string> = ModelCallbackTools<Contract, Model, 'public'>

/** A condition on a list, for a helper that takes one. It must name whose lists they are. */
export type ListCondition = (list: Row<'TaskList'>, tools: Tools<'TaskList'>) => ReturnType<Tools<'TaskList'>['fns']['and']>

/**
 * Lists this person is on: `onListWhere` in lib/list-people.ts. Also the lists whose TASKS they may
 * open, `listVisibilityWhere(id, { includePublic: false, reachesTasks: true })`.
 */
export const onList = (userId: string) => (list: Row<'TaskList'>, { fns }: Tools<'TaskList'>) =>
  fns.or(
    list.ownerId.eq(userId),
    list.listMembers.some({ userId }),
    list.project.some({ ownerId: userId }),
    list.project.some(project => project.members.some({ userId })),
  )

/** Lists this person is not on: exactly the ones {@link onList} leaves. */
export const offList = (userId: string) => (list: Row<'TaskList'>, { fns }: Tools<'TaskList'>) =>
  fns.and(
    list.ownerId.neq(userId),
    list.listMembers.none({ userId }),
    list.project.none({ ownerId: userId }),
    list.project.none(project => project.members.some({ userId })),
  )

/** Tasks this person has, leading them or sharing them with whoever leads. */
export const assignedTo = (userId: string) => (task: Row<'Task'>, { fns }: Tools<'Task'>) =>
  fns.or(
    task.assigneeId.eq(userId),
    fns.raw`${task.assigneeIds} @> array[${userId}]::text[]`.returns('pg/bool@1'),
  )

/** Projects this person is in, as their owner or a member. */
export const inProject = (userId: string) => (project: Row<'Project'>, { fns }: Tools<'Project'>) =>
  fns.or(project.ownerId.eq(userId), project.members.some({ userId }))

/**
 * SQL's half of "owned by one of these", which `personalAgentOwnerId` then settles:
 * `agentsOwnedByWhere` in lib/custom-agents/agent-list-seats.ts.
 */
export const agentOwnedByOneOf = (personIds: string[]) => (user: Row<'User'>, { fns }: Tools<'User'>) =>
  fns.and(
    user.isAIAgent.eq(true),
    user.aiAgentType.eq(PERSONAL_AGENT_TYPE),
    fns.or(user.agentOwnerId.in(personIds), ...personIds.map(id => user.aiAgentConfig.like(`%${id}%`))),
  )
