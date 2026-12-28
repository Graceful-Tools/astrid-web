/**
 * ADEV-1377: what the approved Messages service and its message tokens may reach, and
 * where the setting counts. What they do with it is tests/integration/postgres/messages-service-adev-1377.test.ts.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { isMessagesServicePath, MESSAGE_TOKEN_SCOPES, messageTokenAllows } from '@/lib/messages-service-access'
import inventory from '@/tests/fixtures/route-scope-inventory.json'

const allows = (method: string, path: string) => messageTokenAllows(method, path, 'c1')

describe('a message token', () => {
  it('reads and changes the tasks of the person who asked, and reads the conversation', () => {
    for (const [method, path] of [
      ['GET', '/api/v1/tasks'], ['POST', '/api/v1/tasks'], ['GET', '/api/v1/tasks/t1'], ['PUT', '/api/v1/tasks/t1'],
      ['POST', '/api/v1/tasks/t1/comments'], ['GET', '/api/v1/lists'], ['GET', '/api/v1/lists/l1'],
      ['GET', '/api/v1/users/me/open-tasks'], ['GET', '/api/v1/chat/channels/c1/messages'],
    ]) expect(allows(method, path), `${method} ${path}`).toBe(true)
  })

  it.each([
    ['DELETE', '/api/v1/tasks/t1'],
    ['POST', '/api/v1/tasks/copy'],
    ['PUT', '/api/v1/tasks/copy'],
    ['POST', '/api/v1/tasks/t1/claim'],
    ['POST', '/api/v1/tasks/t1/approve'],
    ['PUT', '/api/v1/lists/l1'],
    ['POST', '/api/v1/lists/l1/members'],
    ['GET', '/api/v1/chat/channels/c2/messages'],
    ['POST', '/api/v1/chat/channels/c1/messages'],
    ['POST', '/api/v1/oauth/clients'],
    ['POST', '/api/v1/chat/service'],
    ['GET', '/api/v1/users/me/agent-modes'],
    ['GET', '/api/v1/tasks/'],
    ['GET', '/api/v1/tasks/t1/../../oauth/clients'],
    ['GET', '/api/user/api-keys'],
  ])('is refused %s %s', (method, path) => {
    expect(allows(method, path)).toBe(false)
  })

  it('reaches exactly these routes of the whole API, each of which also asks for a scope', () => {
    const reached = Object.entries(inventory as Record<string, string>)
      .map(([file, scopes]) => {
        const path = `/api/v1/${file.replace(/\/route\.ts$/, '')}`.replace('[channelId]', 'c1').replace(/\[[^\]]+\]/g, 'x1')
        const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].filter(method => allows(method, path))
        return { file, scopes, methods }
      })
      .filter(route => route.methods.length > 0)
    expect(reached.map(route => `${route.file} ${route.methods.join(',')}`).sort()).toEqual([
      'chat/channels/[channelId]/messages/route.ts GET',
      'lists/[id]/route.ts GET',
      'lists/route.ts GET',
      'projects/route.ts GET',
      'search/route.ts GET',
      'tasks/[id]/comments/route.ts GET,POST',
      'tasks/[id]/route.ts GET,PUT',
      'tasks/route.ts GET,POST',
      'users/me/open-tasks/route.ts GET',
    ])
    expect(reached.filter(route => !route.scopes.startsWith('all:'))).toEqual([])
  })

  it('holds no scope to delete, manage or post messages', () => {
    expect(MESSAGE_TOKEN_SCOPES.filter(scope => /delete|members|manage|user:|chat:write|messages:|\*/.test(scope))).toEqual([])
  })
})

describe("the service's own login", () => {
  it('works on its own routes and no others', () => {
    expect(isMessagesServicePath('/api/v1/chat/service')).toBe(true)
    expect(isMessagesServicePath('/api/v1/chat/service/requests/m1')).toBe(true)
    for (const path of ['/api/v1/chat/services', '/api/v1/chat/computer', '/api/v1/tasks', '/api/v1/chat']) {
      expect(isMessagesServicePath(path)).toBe(false)
    }
  })
})

describe('the setting', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
    vi.doUnmock('@/lib/brand/config')
  })
  const read = async (shared: boolean, single: string, binding: string) => {
    vi.resetModules()
    vi.doMock('@/lib/brand/config', () => ({ IS_ASTRID_IDENTITY: shared }))
    vi.stubEnv('ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS', single)
    vi.stubEnv('ASTRID_MESSAGES_SERVICE_BINDING', binding)
    return (await import('@/lib/messages-service-setting')).messagesServiceBindingId()
  }

  it('counts only on a dedicated deployment with its own brand', async () => {
    expect(await read(false, 'true', 'b1')).toBe('b1')
    expect(await read(true, 'true', 'b1')).toBeNull()
    expect(await read(false, '', 'b1')).toBeNull()
    expect(await read(false, 'true', '')).toBeNull()
  })
})
