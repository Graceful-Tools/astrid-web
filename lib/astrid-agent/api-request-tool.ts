/**
 * Astrid's one tool: a request to the v1 API as the person she is answering.
 *
 * Moved out of lib/astrid-agent-runtime.ts with ADEV-1283, which added the two
 * things a caller must not be able to talk her out of: a delete is held until
 * the person says yes (lib/astrid-agent/held-delete.ts), and every change is
 * recorded so the reply can say what really happened.
 */

import { BRAND } from '@/lib/brand/config'
import { broadcastToUsers } from '@/lib/sse-utils'
import { getTokenForUser } from '@/lib/astrid-api-client'
import { getBaseUrl } from '@/lib/base-url'
import { findLists } from '@/lib/lists/find-lists'
import { createLogger } from '@/lib/logger'
import { recordAction, type RunAction, type RunItem, type ToolContext, type ToolRun } from '@/lib/astrid-agent/tool-run'

const log = createLogger('astrid-agent.api-request')

export const TOOLS_CLAUDE = [
  {
    name: 'api_request',
    description: `Make an authenticated HTTP request to the ${BRAND.appName} API. Use this for ALL actions: creating tasks, updating tasks, listing tasks, creating lists, adding comments, etc. See the API documentation in your system prompt for available endpoints.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'DELETE'], description: 'HTTP method' },
        path: { type: 'string', description: 'API path starting with /api/v1/ (e.g. /api/v1/tasks, /api/v1/lists)' },
        body: { type: 'object', description: 'Request body for POST/PUT requests. Omit for GET/DELETE.' },
        query: { type: 'object', description: 'Query parameters as key-value pairs for GET requests.' },
      },
      required: ['method', 'path'],
    },
  },
]

export const TOOLS_OPENAI = TOOLS_CLAUDE.map(t => ({
  type: 'function' as const,
  function: { name: t.name, description: t.description, parameters: t.input_schema },
}))

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

/** Signing the person out and deleting their account are never the assistant's to do. */
const FORBIDDEN_PATH = /^\/api\/v1\/auth(\/|$)|\/delete\/?$/

/** One API call as `userId`. Shared with the confirmed delete, which has no model in it. */
export async function callApi(
  userId: string,
  method: string,
  url: string,
  body?: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; body: Record<string, any> }> {
  const token = await getTokenForUser(userId)
  const res = await fetch(url, {
    method,
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body && ['POST', 'PUT', 'PATCH'].includes(method) ? { body: JSON.stringify(body) } : {}),
  })
  const responseBody = (await res.json().catch(() => null)) ?? {}
  return { ok: res.ok, status: res.status, body: responseBody }
}

/** Remember every title in a response, so a later report can name the item by it. */
function rememberTitles(run: ToolRun, body: Record<string, any>): void {
  const rows = [body.task, body.list, ...(Array.isArray(body.tasks) ? body.tasks : []), ...(Array.isArray(body.lists) ? body.lists : [])]
  for (const row of rows) {
    const title = row?.title ?? row?.name
    if (typeof row?.id === 'string' && typeof title === 'string') run.titles.set(row.id, title)
  }
}

/** What a request was about, from its path, what was sent and what came back. */
function describeRequest(
  run: ToolRun, method: string, pathname: string,
  sent: Record<string, unknown> | undefined, received: Record<string, any>,
): { kind: RunAction['kind']; item: RunItem } {
  const [, collection, pathId, sub] = /^\/api\/v1\/(\w+)(?:\/([^/]+))?(?:\/([^/]+))?/.exec(pathname) ?? []
  const type = collection === 'tasks' ? 'task' : collection === 'lists' ? 'list' : 'other'
  const row = type === 'task' ? received.task : type === 'list' ? received.list : undefined
  const id = pathId ?? row?.id
  const title = (id && run.titles.get(id)) ?? sent?.title ?? sent?.name
  return {
    kind: sub === 'comments' ? 'commented' : method === 'POST' && !pathId ? 'created' : 'updated',
    item: { type, id, title: typeof title === 'string' ? title : undefined },
  }
}

/** Hold a delete for the person's yes, once we know what it would delete. */
async function holdDelete(url: URL, context: ToolContext): Promise<string> {
  const [, collection, id] = /^\/api\/v1\/(tasks|lists)\/([^/]+)\/?$/.exec(url.pathname) ?? []
  if (!id) return JSON.stringify({ error: 'You can only delete a task or a list. Tell the person to do this themselves.' })

  const path = `/api/v1/${collection}/${id}`
  const { run, userId } = context
  if (!run.heldDeletes.some(held => held.path === path)) {
    const found = await callApi(userId, 'GET', `${url.origin}${path}`)
    if (!found.ok) return JSON.stringify({ error: found.body.error || `HTTP ${found.status}`, status: found.status })
    rememberTitles(run, found.body)
    run.heldDeletes.push({ type: collection === 'tasks' ? 'task' : 'list', id, path, title: run.titles.get(id) })
  }
  return JSON.stringify({
    deleted: false,
    message: 'NOT deleted. The person must confirm first, and is being asked for you. Do not retry and do not say it was deleted. Finish anything else they asked for.',
  })
}

/** Tell the person's open apps what changed. */
function broadcastChange(userId: string, method: string, pathname: string, body: Record<string, any>): void {
  const send = (type: Parameters<typeof broadcastToUsers>[1]['type'], data: Record<string, unknown>) =>
    broadcastToUsers([userId], { type, timestamp: new Date().toISOString(), data }).catch(() => {})
  if (/\/api\/v1\/tasks/.test(pathname) && body.task) {
    const type = pathname.includes('/comments') ? 'comment_created'
      : method === 'POST' ? 'task_created'
      : body.task.completed ? 'task_completed'
      : 'task_updated'
    send(type, { taskId: body.task.id, task: body.task })
  }
  if (/\/api\/v1\/lists/.test(pathname) && body.list && method === 'POST') send('list_created', { list: body.list })
}

export async function executeTool(
  toolName: string,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<string> {
  if (toolName !== 'api_request') {
    return JSON.stringify({ error: `Unknown tool: ${toolName}` })
  }

  try {
    const method = String(input.method).toUpperCase()
    const body = input.body as Record<string, unknown> | undefined
    const query = input.query as Record<string, string> | undefined
    // Judged on the RESOLVED path: `/api/v1/../x` starts with /api/v1/ and is not under it.
    const url = new URL(String(input.path), getBaseUrl())

    if (url.origin !== new URL(getBaseUrl()).origin || !url.pathname.startsWith('/api/v1/')) {
      return JSON.stringify({ error: 'Only /api/v1/ endpoints are allowed' })
    }
    if (!METHODS.includes(method) || FORBIDDEN_PATH.test(url.pathname)) {
      return JSON.stringify({ error: 'This request is not allowed. Tell the person to do it themselves.' })
    }
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value))

    if (method === 'DELETE') return await holdDelete(url, context)

    // Whole, these two outgrow the model on an account with many lists or long tasks (ADEV-1364).
    const path = url.pathname.replace(/\/$/, '')
    if (method === 'GET' && path === '/api/v1/tasks' && !url.searchParams.has('omit')) {
      url.searchParams.set('omit', 'description,listMembers')
    }

    const { run, userId } = context
    const request = `${method} ${url.pathname} ${body?.title ?? body?.name ?? ''}`
    const res = await callApi(userId, method, url.toString(), body).catch(error => {
      if (method !== 'GET') recordAction(run, { ...describeRequest(run, method, url.pathname, body, {}), kind: 'failed', request })
      throw error
    })
    if (res.ok) rememberTitles(run, res.body)

    if (method !== 'GET') {
      const about = describeRequest(run, method, url.pathname, body, res.body)
      recordAction(run, { ...about, kind: res.ok ? about.kind : 'failed', request })
      if (res.ok) broadcastChange(userId, method, url.pathname, res.body)
    }

    if (!res.ok) return JSON.stringify({ error: res.body.error || `HTTP ${res.status}`, status: res.status })
    if (method === 'GET' && path === '/api/v1/lists' && Array.isArray(res.body.lists)) {
      const { search, limit } = Object.fromEntries(url.searchParams)
      return JSON.stringify(findLists(res.body.lists, { search, limit: limit ? Number(limit) : undefined }))
    }
    return JSON.stringify(res.body)
  } catch (error) {
    log.error({ err: error }, `[${BRAND.appName}] api_request failed:`)
    return JSON.stringify({ error: error instanceof Error ? error.message : 'Request failed' })
  }
}
