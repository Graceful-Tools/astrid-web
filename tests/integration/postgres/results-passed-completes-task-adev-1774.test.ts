/**
 * ADEV-1774: a task in Pending results whose experiment passed is completed, through the real task
 * service on a real Postgres. The unit tests fake `completeTask`, which is how a completion source
 * the service refuses went unnoticed: the task stayed in the column and every run tried again.
 */
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { storedGoalsAndGuardrails } from '@/lib/goals-guardrails'
import { RESULTS_STATUS_ROLE } from '@/lib/board-presets'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

let prisma: PrismaClient
const prefix = runPrefix('results-passed')
let ownerId = ''
let projectId = ''
let listId = ''

beforeAll(async () => {
  prisma = await connectAppPrisma()
  ownerId = (await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-owner@example.test`, name: 'Owner' }) })).id
  projectId = (await prisma.project.create({
    data: {
      name: prefix, color: '#3b82f6', ownerId,
      members: { create: { userId: ownerId, role: 'admin' } },
      goalsAndGuardrails: {
        goals: [{
          id: 'g1', statement: 'Convert more',
          metric: {
            direction: 'up', unit: '%', current: 6.4, measuredAt: new Date(Date.now() - 3_600_000).toISOString(),
            source: { connectorId: 'mc', metricKey: 'conv' },
          },
        }],
        guardrails: [],
      },
    },
  })).id
  listId = (await prisma.taskList.create({
    data: buildListCreate(ownerId, { name: prefix, project: { connect: { id: projectId } } }),
  })).id
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('a passed experiment completes its task (ADEV-1774)', () => {
  it('completes it once, says so, and records the goal measurement', async () => {
    const { id: taskId } = await prisma.task.create({
      data: {
        title: `${prefix}-task`, creatorId: ownerId, statusRole: RESULTS_STATUS_ROLE, lists: { connect: { id: listId } },
        experiments: {
          create: {
            projectId, kind: 'experiment', externalKey: 'exp-412', state: 'concluded', verdict: 'improving',
            fetchedAt: new Date(), snapshot: { metrics: [{ metricKey: 'conv', goalId: 'g1' }] },
          },
        },
      },
    })
    const { settleResultsTask } = await import('@/services/task-experiment.service')

    expect(await settleResultsTask(taskId)).toBe('completed')

    const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } })
    expect(task).toMatchObject({ completed: true, completedSource: 'astrid', statusRole: null })
    expect(task.completedAt).toBeInstanceOf(Date)
    const passed = () => prisma.comment.count({ where: { taskId, systemEventType: 'RESULTS_PASSED' } })
    expect(await passed()).toBe(1)
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })
    expect(storedGoalsAndGuardrails(project.goalsAndGuardrails).goals[0].history).toEqual([
      expect.objectContaining({ taskId, externalId: `results:${taskId}:g1` }),
    ])

    // The next run of the job finds nothing left to do.
    expect(await settleResultsTask(taskId)).toBe('not-in-column')
    expect(await passed()).toBe(1)
  })
})
