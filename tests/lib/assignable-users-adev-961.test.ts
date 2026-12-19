/**
 * ADEV-961 — one request and one order for "who can this be given to", and
 * the list colour choices pinned to the design tokens.
 */
import { describe, expect, it } from 'vitest'
import { assignableUsersUrl, isAssignable, sortAssignableUsers } from '@/lib/assignable-users'
import { LIST_COLOR_PALETTE } from '@/lib/brand/colors'
import tokens from '@/packages/astrid-design/tokens.resolved.json'

describe('assignableUsersUrl (ADEV-961)', () => {
  it('asks for a task\'s and its lists\' people, with agents', () => {
    const url = assignableUsersUrl({ taskId: 't1', listIds: ['a', 'b'], includeAIAgents: true })
    expect(url.startsWith('/api/v1/users/search?')).toBe(true)
    const params = new URLSearchParams(url.split('?')[1])
    expect(params.get('q')).toBe('')
    expect(params.get('taskId')).toBe('t1')
    expect(params.get('listIds')).toBe('a,b')
    expect(params.get('includeAIAgents')).toBe('true')
  })

  it('leaves out what it was not given', () => {
    const params = new URLSearchParams(assignableUsersUrl({ query: 'sam', listIds: [] }).split('?')[1])
    expect(params.get('q')).toBe('sam')
    expect(params.has('taskId')).toBe(false)
    expect(params.has('listIds')).toBe(false)
    expect(params.has('includeAIAgents')).toBe(false)
  })
})

describe('sortAssignableUsers (ADEV-961)', () => {
  const users = [
    { id: 'z', name: 'Zed', email: 'z@example.com' },
    { id: 'me', name: 'Me', email: 'me@example.com' },
    { id: 'a', name: null, email: 'amy@example.com' },
    { id: 'bot', name: 'Claude', email: 'claude@example.com', isAIAgent: true },
  ]

  it('puts agents first, then the viewer, then the rest by name or email', () => {
    expect(sortAssignableUsers(users, 'me').map(user => user.id)).toEqual(['bot', 'me', 'a', 'z'])
  })

  it('does not reorder the array it was given', () => {
    sortAssignableUsers(users, 'me')
    expect(users[0].id).toBe('z')
  })
})

describe('isAssignable (ADEV-414, ADEV-961)', () => {
  it('only an agent marked not connected cannot be given a task', () => {
    expect(isAssignable({ isConnected: false })).toBe(false)
    expect(isAssignable({ isConnected: true })).toBe(true)
    expect(isAssignable({})).toBe(true)
  })
})

describe('the list colour choices are the tokens\' (ADEV-961)', () => {
  // lib/brand/colors.ts restates palette.list because importing the token JSON
  // there grew the first-load bundle (ADEV-947). This is what keeps the copy honest.
  it('LIST_COLOR_PALETTE equals palette.list, in order', () => {
    const palette = (tokens as { palette: { list: string[] } }).palette.list
    expect(LIST_COLOR_PALETTE.map(colour => colour.toLowerCase())).toEqual(palette.map(colour => colour.toLowerCase()))
  })
})
