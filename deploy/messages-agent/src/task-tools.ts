/**
 * The tools an agent gets by default: the person's tasks and lists, over the app's API, with
 * the token that came with their message. The app decides what that token may reach (only what
 * the person can, and only while the message is being answered). There is no tool here for
 * files, commands or the web.
 */

import { createHash } from 'node:crypto'
import type { TaskTool } from './agent.ts'

/** Calls the app as the person who asked. */
export type AsPerson = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => Promise<{ status: number; body: any }>

export interface TaskTools {
  tools: TaskTool[]
  /** Whether a change was sent. A failed answer is then not started again from the top. */
  changedSomething(): boolean
}

const MAX_RESULT_CHARS = 40_000

const text = (description: string) => ({ type: 'string', description })
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object', properties, required, additionalProperties: false,
})

const TASK_ID = text('The task: an id from another tool')
const TASK_FIELDS = {
  title: text('The title'),
  description: text('The description, in markdown'),
  priority: { type: 'integer', minimum: 0, maximum: 3, description: '0 none, 1 low, 2 medium, 3 high' },
  dueDateTime: text('When it is due, in ISO 8601 with an offset. For a whole day, midnight UTC of that day with isAllDay true'),
  isAllDay: { type: 'boolean', description: 'True when it is due on a day, not at a time' },
}

const pick = (args: Record<string, unknown>, names: string[]) =>
  Object.fromEntries(names.filter(name => args[name] !== undefined).map(name => [name, args[name]]))

const listNames = (task: any) => (task.lists ?? []).map((list: any) => list.name)

/** The parts of a task worth an agent's attention. Email addresses are left out. */
const brief = (task: any) => ({
  id: task.id,
  title: task.title,
  completed: task.completed,
  priority: task.priority,
  due: task.dueDateTime ?? null,
  isAllDay: task.isAllDay,
  status: task.statusRole ?? undefined,
  assignee: task.assignee?.name ?? null,
  lists: listNames(task),
})

export function taskTools(call: AsPerson, messageId: string): TaskTools {
  let changed = false
  const sent = new Map<string, number>()

  /** The same change asked for again by a second attempt at this message is made once. */
  const requestId = (what: unknown): string => {
    const key = JSON.stringify(what)
    const count = (sent.get(key) ?? 0) + 1
    sent.set(key, count)
    return createHash('sha256').update(`${messageId}:${count}:${key}`).digest('hex')
  }

  const read = async (path: string, shape: (body: any) => unknown): Promise<unknown> => {
    const { status, body } = await call('GET', path)
    return status < 300 ? shape(body) : refusal(status, body)
  }
  const write = async (method: 'POST' | 'PUT', path: string, content: unknown, shape: (body: any) => unknown) => {
    changed = true
    const { status, body } = await call(method, path, content)
    return status < 300 ? shape(body) : refusal(status, body)
  }
  const refusal = (status: number, body: any) => ({ error: body?.error ?? 'refused', status })

  const taskPath = (args: Record<string, unknown>) => {
    // An id or an identifier such as WEB-12, so never a way to another path.
    if (typeof args.taskId !== 'string' || !/^[\w-]+$/.test(args.taskId)) throw new Error('taskId must be an id from another tool')
    return `/api/v1/tasks/${args.taskId}`
  }

  const tool = (
    name: string,
    description: string,
    parameters: Record<string, unknown>,
    run: (args: Record<string, unknown>) => Promise<unknown>,
  ): TaskTool => ({
    name,
    description,
    parameters,
    async run(args) {
      let result: unknown
      try {
        result = await run((args ?? {}) as Record<string, unknown>)
      } catch (error) {
        result = { error: error instanceof Error ? error.message : String(error) }
      }
      const answer = JSON.stringify(result)
      return answer.length > MAX_RESULT_CHARS ? `${answer.slice(0, MAX_RESULT_CHARS)}… (cut short)` : answer
    },
  })

  const tools = [
    tool(
      'get_my_tasks',
      "The person's own open tasks across all their lists, with today's date and their time zone. Each part is sorted by priority (3 high, 0 none), then due date.",
      object({
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Most tasks in each part. Default 30' },
        listId: text('Only their tasks in this list'),
      }),
      args => {
        const query = new URLSearchParams(Object.entries(pick(args, ['limit', 'listId'])).map(([name, value]) => [name, String(value)]))
        return read(`/api/v1/users/me/open-tasks?${query}`, ({ meta: _meta, ...tasks }) => tasks)
      },
    ),
    tool('get_lists', "The person's lists: names and ids.", object({}), () =>
      read('/api/v1/lists', body => (body.lists ?? []).map((list: any) => ({ id: list.id, name: list.name, privacy: list.privacy })))),
    tool(
      'get_list_tasks',
      'The open tasks in one list, whoever they are assigned to.',
      object({ listId: text('The list, from get_lists') }, ['listId']),
      args => {
        const query = new URLSearchParams({ listId: String(args.listId), completed: 'false', limit: '100', omit: 'description,listMembers' })
        return read(`/api/v1/tasks?${query}`, body => ({ total: body.meta?.total, tasks: (body.tasks ?? []).map(brief) }))
      },
    ),
    tool(
      'search_tasks',
      'Find tasks and lists by words in them.',
      object({ query: text('The words') }, ['query']),
      args => read(`/api/v1/search?${new URLSearchParams({ q: String(args.query) })}`, body => ({
        tasks: (body.tasks ?? []).map(brief),
        lists: (body.lists ?? []).map((list: any) => ({ id: list.id, name: list.name })),
      })),
    ),
    tool('get_task', 'One task with its description.', object({ taskId: TASK_ID }, ['taskId']), args =>
      read(taskPath(args), ({ task }) => ({ ...brief(task), description: task.description }))),
    tool('get_comments', 'The comments on a task, oldest first.', object({ taskId: TASK_ID }, ['taskId']), args =>
      read(`${taskPath(args)}/comments`, body => (body.comments ?? []).slice(-50).map((comment: any) => ({
        from: comment.author?.name ?? null, at: comment.createdAt, text: comment.content,
      })))),
    tool(
      'create_task',
      'Create a task. Only when the person asks for one.',
      object({ ...TASK_FIELDS, listId: text('The list to put it in, from get_lists') }, ['title', 'listId']),
      args => {
        const content = { ...pick(args, Object.keys(TASK_FIELDS)), listIds: [args.listId] }
        return write('POST', '/api/v1/tasks', { ...content, clientRequestId: requestId(content) }, body => brief(body.task))
      },
    ),
    tool(
      'update_task',
      'Change a task or complete it. Only what the person asks for.',
      object({ taskId: TASK_ID, ...TASK_FIELDS, completed: { type: 'boolean', description: 'True to complete it' } }, ['taskId']),
      args => write('PUT', taskPath(args), pick(args, [...Object.keys(TASK_FIELDS), 'completed']), body => brief(body.task)),
    ),
    tool(
      'add_comment',
      'Comment on a task. Only when the person asks for it; your answer to them is posted for you.',
      object({ taskId: TASK_ID, content: text('The comment, in markdown') }, ['taskId', 'content']),
      args => {
        const path = `${taskPath(args)}/comments`
        const content = { content: args.content, type: 'MARKDOWN' }
        return write('POST', path, { ...content, clientRequestId: requestId([path, content]) }, () => ({ ok: true }))
      },
    ),
  ]
  return { tools, changedSomething: () => changed }
}
