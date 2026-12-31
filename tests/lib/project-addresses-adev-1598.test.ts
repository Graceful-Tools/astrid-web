/**
 * ADEV-1598: which addresses in a payload are found, and what is sent when nothing can be looked up.
 * Who may see whose is asked of real Postgres in
 * tests/integration/postgres/project-addresses-adev-1598.test.ts.
 */
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  taskList: { findMany: vi.fn() }, task: { findMany: vi.fn() },
  chatChannel: { findMany: vi.fn() }, user: { findMany: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({ prisma: db }))

import { findAddresses, hideProjectAddresses, splitByAddresses } from '@/lib/project-addresses'

const ann = { id: 'ann', name: 'Ann', email: 'ann@example.test' }
const emails = (value: unknown) => findAddresses(value).map(found => found.email)
const inProject = { id: 'L1', ownerId: 'owner', listMembers: [{ userId: 'guest' }], project: { ownerId: 'ann', members: [] } }

beforeEach(() => {
  for (const model of Object.values(db)) model.findMany.mockReset().mockResolvedValue([])
})

describe('finding addresses', () => {
  it('looks at people on a list, a task, a comment or a message', () => {
    expect(emails({ id: 'L1', privacy: 'SHARED', defaultAssignee: ann })).toEqual([ann.email])
    expect(emails({ id: 't', listIds: ['L1'], creator: ann, comments: [{ id: 'c', content: 'x', authorId: 'ann', author: ann }] })).toHaveLength(2)
    expect(emails({ id: 'c', taskId: 't', author: ann })).toEqual([ann.email])
    expect(emails({ id: 'm', channelId: 'ch', author: ann })).toEqual([ann.email])
  })

  it('leaves alone what belongs to no list, agents, invitations and what people wrote', () => {
    expect(emails({ user: ann })).toEqual([])
    expect(emails({ id: 't', listIds: ['L1'], assignee: { ...ann, isAIAgent: true } })).toEqual([])
    expect(emails({ id: 'L1', privacy: 'SHARED', invitations: [{ id: 'i', listId: 'L1', token: 'x', email: 'new@example.test' }] })).toEqual([])
    expect(emails({ id: 'c', taskId: 't', authorId: 'ann', content: 'write to bob@example.test' })).toEqual([])
  })

  it('asks the database nothing for a list in no project beyond that', async () => {
    db.taskList.findMany.mockResolvedValue([{ id: 'L9', ownerId: 'guest', listMembers: [], project: null }])
    const task = { id: 't', listIds: ['L9'], creator: ann }
    expect(await hideProjectAddresses('guest', task)).toBe(task)
    // Once for the address, once for whether the list itself may be named (ADEV-1623).
    expect(db.taskList.findMany).toHaveBeenCalledTimes(2)
    await hideProjectAddresses('guest', { id: 't', title: 'nobody in it, on no list' })
    expect(db.taskList.findMany).toHaveBeenCalledTimes(2)
  })
})

describe('hiding them', () => {
  beforeEach(() => { db.taskList.findMany.mockResolvedValue([inProject]) })

  it('leaves the field out, keeps the person, and does not touch the original', async () => {
    const task = { id: 't', listIds: ['L1'], creator: ann, dueDateTime: new Date(0) }
    expect(await hideProjectAddresses('guest', task)).toEqual({ ...task, creator: { id: 'ann', name: 'Ann' } })
    expect(task.creator.email).toBe(ann.email)
  })

  it('does not let an address through as a name, nor in a comment Astrid wrote', async () => {
    db.user.findMany.mockResolvedValue([{ id: 'ann', email: ann.email }, { id: 'owner', email: 'owner@example.test' }])
    const seen = await hideProjectAddresses('guest', {
      taskId: 't', task: { id: 't', listId: 'L1', assignerName: ann.email }, updaterName: 'owner@example.test',
      comments: [{ id: 'c', authorId: null, content: `${ann.email} created this task. owner@example.test moved it.` }],
    })
    expect(seen.task.assignerName).toBe('Someone')
    expect(seen.updaterName).toBe('owner@example.test')
    expect(seen.comments[0].content).toBe('Someone created this task. owner@example.test moved it.')
  })

  it('leaves the names of files, lists, projects and columns alone, and still hides an address in authorName (ADEV-1614)', async () => {
    const things = {
      attachments: [{ id: 'a', name: 'logo@2x.png' }],
      lists: [{ id: 'L1', name: 'team@home' }],
      listName: 'team@home',
      projectName: 'team@home',
      project: { id: 'P1', name: 'team@home' },
    }
    const comment = {
      id: 'c', authorId: 'ann', content: 'x', attachmentName: 'logo@2x.png',
      secureFiles: [{ id: 'f', originalName: 'logo@2x.png' }, { id: 'g', name: 'logo@2x.png' }],
    }
    const task = { id: 't', listIds: ['L1'], ...things, comments: [{ ...comment, authorName: ann.email }] }
    expect(await hideProjectAddresses('guest', task)).toEqual({ ...task, comments: [{ ...comment, authorName: 'Someone' }] })

    const list = { id: 'L1', name: 'team@home', privacy: 'SHARED', boardStates: [{ role: 'r', name: 'qa@home' }] }
    expect(await hideProjectAddresses('guest', { ...list, owner: { id: 'ann', name: ann.email } }))
      .toEqual({ ...list, owner: { id: 'ann', name: null } })
  })

  it('sends one copy to each group who may see the same', async () => {
    const groups = await splitByAddresses(['guest', 'ann', 'owner'], { id: 't', listIds: ['L1'], creator: ann })
    expect(groups.map(group => group.viewerIds)).toEqual([['guest', 'owner'], ['ann']])
    expect(groups[1].value.creator).toBe(ann)
  })

  it('hides every address but your own when the lists cannot be read', async () => {
    db.taskList.findMany.mockRejectedValue(new Error('down'))
    const task = { id: 't', listIds: ['L1'], creator: ann }
    expect((await hideProjectAddresses('guest', task)).creator).toEqual({ id: 'ann', name: 'Ann' })
    expect((await hideProjectAddresses('ann', task)).creator).toBe(ann)
  })

  it('ADEV-1623: names only lists the payload shows the reader to be on when the lists cannot be read', async () => {
    db.taskList.findMany.mockRejectedValue(new Error('down'))
    const mine = { id: 'L1', name: 'Mine', ownerId: 'owner', listMembers: [{ userId: 'guest' }] }
    const task = {
      id: 't', listIds: ['L1', 'L2'], lists: [mine, { id: 'L2', name: 'Secret' }],
      comments: [{ id: 'c', authorId: null, content: 'Ann added this to list "Secret"' }],
    }
    expect(await hideProjectAddresses('guest', task)).toEqual({
      id: 't', listIds: ['L1'], lists: [mine],
      comments: [{ id: 'c', authorId: null, content: 'Ann added this to another list' }],
    })
  })
})

/** vitest cannot load these (ESM imports beside require()), so their source is read instead. */
it.each([
  ['mcp/handlers/tasks.ts', 3], ['mcp/handlers/lists.ts', 2], ['mcp/handlers/comments.ts', 2],
])('the stdio MCP server hides them in every answer with people in %s', (file, answers) => {
  const sent = readFileSync(file, 'utf8').split('JSON.stringify(').slice(1)
  const withPeople = sent.filter(answer => /\b(assignee|creator|author|lists)\b/.test(answer.split('module.exports')[0].split('\nasync function')[0]))
  expect(withPeople.filter(answer => answer.startsWith('await hideProjectAddresses('))).toHaveLength(answers)
  expect(withPeople).toHaveLength(answers)
})
