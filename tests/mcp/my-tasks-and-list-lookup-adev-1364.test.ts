/**
 * ADEV-1364: "What are my most important tasks today?" over MCP. `get_lists` returned every list
 * whole, too large for Claude Code to open, and no tool read a person's tasks across lists.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const loadMyOpenTasks = vi.hoisted(() => vi.fn())
vi.mock('@/lib/tasks/my-open-tasks', () => ({
  loadMyOpenTasks, MAX_OPEN_TASKS_LIMIT: 50, personTimeZone: async () => 'Europe/Paris',
}))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: async () => ({ userId: 'me', source: 'oauth', scopes: ['tasks:read'], isAIAgent: false, user: { id: 'me' } }),
}))

import AstridMCPServerOAuth from '@/mcp/mcp-server-oauth'
import { GET } from '@/app/api/v1/users/me/open-tasks/route'

// About what an owner of many shared lists gets: 400 lists, each with members and instructions.
const MANY = Array.from({ length: 400 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  name: i === 250 ? 'Kitchen Remodel' : `List ${i}`,
  description: 'Instructions. '.repeat(100),
  listMembers: Array.from({ length: 5 }, (_, m) => ({ id: `m${m}`, user: { name: `Member ${m}`, email: `m${m}@example.test` } })),
}))

let requested: string[]
let answer: unknown
beforeEach(() => {
  requested = []
  answer = { lists: MANY }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    requested.push(String(url))
    return { ok: true, json: async () => answer }
  }))
})
afterEach(() => vi.unstubAllGlobals())

async function call(name: string, args?: unknown) {
  const handler = (new AstridMCPServerOAuth({ accessToken: 'astrid_mcp_test' }) as any).server._requestHandlers.get('tools/call')
  const result = await handler({ method: 'tools/call', params: { name, arguments: args } }, {})
  return { text: result.content[0].text as string, isError: !!result.isError }
}

describe('get_lists (ADEV-1364)', () => {
  it('stays small enough to open on an account with 400 lists, and says there are more', async () => {
    const { text } = await call('get_lists')
    const found = JSON.parse(text)
    expect(text.length).toBeLessThan(10_000)
    expect(found).toMatchObject({ total: 400, hasMore: true })
    expect(Object.keys(found.lists[0])).toEqual(['id', 'name'])
  })

  it('finds a list by part of its name', async () => {
    const found = JSON.parse((await call('get_lists', { search: 'remodel kitchen' })).text)
    expect(found).toMatchObject({ lists: [{ name: 'Kitchen Remodel' }], total: 1, hasMore: false })
  })

  it('still gives whole lists when asked, for reading a list\'s instructions', async () => {
    const found = JSON.parse((await call('get_lists', { full: true, search: 'kitchen' })).text)
    expect(found.lists).toEqual([MANY[250]])
    expect(JSON.parse((await call('get_lists', { full: true })).text).lists).toHaveLength(400)
  })
})

describe('get_my_tasks (ADEV-1364)', () => {
  it('needs no list, and passes on only what was asked', async () => {
    answer = { today: '2026-12-28', overdueOrDueToday: { total: 1, tasks: [{ title: 'Pay rent' }] }, meta: { apiVersion: 'v1' } }
    const { text, isError } = await call('get_my_tasks')
    expect(isError).toBe(false)
    expect(JSON.parse(text)).toEqual({ today: '2026-12-28', overdueOrDueToday: { total: 1, tasks: [{ title: 'Pay rent' }] } })
    await call('get_my_tasks', { timeZone: 'America/New_York', limit: 5 })
    expect(requested.map(url => url.split('/api/v1')[1])).toEqual([
      '/users/me/open-tasks',
      '/users/me/open-tasks?timeZone=America%2FNew_York&limit=5',
    ])
  })
})

describe('GET /api/v1/users/me/open-tasks (ADEV-1364)', () => {
  const get = (query = '') => GET(new NextRequest(`http://localhost/api/v1/users/me/open-tasks${query}`), undefined as never)

  it("reads the caller's own tasks in the zone given, else the one they saved", async () => {
    loadMyOpenTasks.mockResolvedValue({ today: '2026-12-28' })
    expect(await (await get()).json()).toMatchObject({ today: '2026-12-28' })
    await get('?timeZone=Asia/Tokyo&limit=5&listId=l1')
    expect(loadMyOpenTasks.mock.calls.map(([args]) => args)).toEqual([
      { userId: 'me', timeZone: 'Europe/Paris', limit: undefined, listId: null },
      { userId: 'me', timeZone: 'Asia/Tokyo', limit: 5, listId: 'l1' },
    ])
  })

  it.each(['?timeZone=Mars/Base', '?limit=0', '?limit=51', '?limit=many'])('refuses %s', async query => {
    expect((await get(query)).status).toBe(400)
  })
})
