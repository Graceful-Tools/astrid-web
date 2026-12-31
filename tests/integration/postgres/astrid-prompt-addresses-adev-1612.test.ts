import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ASTRID_EMAIL } from '@/lib/astrid-agent'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1612, rule R9 of docs/specs/PROJECT_MEMBERSHIP.md: what hosted Astrid is told, she can repeat.
 * So her prompt holds no address the person she is answering may not see. Real rows and the real
 * prompt, caught where it leaves for the model.
 */
const prompts = vi.hoisted(() => [] as string[])
vi.mock('@/lib/astrid-agent/dispatch-ai-service', () => ({
  dispatchToolCall: vi.fn(async ({ systemPrompt }: { systemPrompt: string }) => {
    prompts.push(systemPrompt)
    return 'ok'
  }),
}))
vi.mock('@/lib/api-key-cache', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-key-cache')>()),
  getAIServiceCredential: async () => 'key',
  getPreferredAIService: async () => 'claude',
}))
vi.mock('@/lib/astrid-agent/typing-indicator', () => ({ startTyping: vi.fn(), stopTyping: vi.fn() }))
vi.mock('@/lib/astrid-agent/post-chat-reply', () => ({ postChatReply: vi.fn() }))
vi.mock('@/services/post-comment-as', () => ({ postCommentAs: vi.fn(async () => ({ ok: true })) }))

/** `nameless` is in the project and has no name; `seated` is in it and on the list too. */
const PEOPLE = ['projectOwner', 'nameless', 'seated', 'listOwner', 'guest'] as const
type Person = (typeof PEOPLE)[number]

const prefix = runPrefix('prompt').toLowerCase()
const addressOf = (person: Person) => `${prefix}-${person.toLowerCase()}@example.test`

let prisma: PrismaClient
const id = {} as Record<Person, string>
interface Place { listId: string; channelId: string; taskId: string }
let inProject: Place
let outside: Place

/** A list with a Message by, and a task for, the person with no name. */
async function placeOn(name: string, projectId?: string): Promise<Place> {
  const list = await prisma.taskList.create({
    data: buildListCreate(id.listOwner, {
      name: `${prefix} ${name}`,
      ...(projectId ? { project: { connect: { id: projectId } } } : {}),
      listMembers: { create: [{ userId: id.guest, role: 'member' }, { userId: id.seated, role: 'member' }] },
    }),
  })
  const task = await prisma.task.create({
    data: { title: `${prefix} task`, creatorId: id.listOwner, assigneeId: id.nameless, lists: { connect: { id: list.id } } },
  })
  const channel = await prisma.chatChannel.create({ data: { listId: list.id } })
  for (const person of ['nameless', 'listOwner'] as const) {
    await prisma.chatMessage.create({ data: { channelId: channel.id, authorId: id[person], content: `hello from ${person}` } })
  }
  return { listId: list.id, channelId: channel.id, taskId: task.id }
}

async function promptFor(person: Person, { listId, channelId, taskId }: Place, where: 'message' | 'comment'): Promise<string> {
  const { processAstridMessage, processAstridComment } = await import('@/lib/astrid-agent-runtime')
  prompts.length = 0
  const asker = { userId: id[person], userName: `The ${person}`, listId }
  if (where === 'message') {
    await processAstridMessage({ ...asker, userMessage: 'Who wrote that?', channelId, replyClientRequestId: `${prefix}-${person}` })
  } else {
    await processAstridComment({ ...asker, commentContent: 'Who is on this?', taskId, taskTitle: 'task' })
  }
  expect(prompts).toHaveLength(1)
  return prompts[0]
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  await prisma.user.upsert({
    where: { email: ASTRID_EMAIL },
    update: {},
    create: buildUserCreate({ email: ASTRID_EMAIL, name: 'Astrid', isAIAgent: true }),
  })
  for (const person of PEOPLE) {
    id[person] = (await prisma.user.create({
      data: buildUserCreate({ email: addressOf(person), name: person === 'nameless' ? null : `The ${person}` }),
    })).id
  }
  const project = await prisma.project.create({
    data: {
      name: `${prefix}-project`, color: '#3b82f6', ownerId: id.projectOwner,
      members: { create: (['nameless', 'seated'] as const).map(person => ({ userId: id[person], role: 'member' })) },
    },
  })
  inProject = await placeOn('L1', project.id)
  outside = await placeOn('L9')
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('ADEV-1612: Astrid is not told an address the person she answers may not see', () => {
  it('a guest asking in Messages', async () => {
    const prompt = await promptFor('guest', inProject, 'message')
    expect(prompt).not.toContain(addressOf('nameless'))
    expect(prompt).toContain('Someone: hello from nameless')
    expect(prompt).toContain('The listOwner: hello from listOwner')
    expect(prompt).toContain(`${prefix} task → Someone`)
  })

  it('a guest asking in a comment', async () => {
    const prompt = await promptFor('guest', inProject, 'comment')
    expect(prompt).not.toContain(addressOf('nameless'))
    expect(prompt).toContain(`${prefix} task → Someone`)
  })

  it("a project member's prompt is as it was", async () => {
    const message = await promptFor('seated', inProject, 'message')
    expect(message).toContain(`${addressOf('nameless')}: hello from nameless`)
    expect(message).toContain(`${prefix} task → ${addressOf('nameless')}`)
    expect(await promptFor('seated', inProject, 'comment')).toContain(`${prefix} task → ${addressOf('nameless')}`)
  })

  it('a list outside every project is as it was', async () => {
    const prompt = await promptFor('guest', outside, 'message')
    expect(prompt).toContain(`${addressOf('nameless')}: hello from nameless`)
    expect(prompt).toContain(`${prefix} task → ${addressOf('nameless')}`)
  })
})
