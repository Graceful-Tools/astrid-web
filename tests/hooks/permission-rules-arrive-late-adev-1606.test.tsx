/**
 * ADEV-1606: the permission rules can arrive after the app is drawn, on reconnect. Screens that had
 * remembered "you may not edit this" for a list have to ask again, without anything else changing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import type { Task, TaskList, User } from '@/types/task'
import { setListPermissionsCore } from '@/lib/list-permissions'
import { installTestListPermissionsCore } from '../helpers/list-permissions-core'

const door = vi.hoisted(() => ({ state: 'unavailable', listeners: new Set<() => void>() }))
const apiGet = vi.hoisted(() => vi.fn(() => new Promise(() => undefined)))
const toastApi = vi.hoisted(() => ({ toast: () => undefined }))

vi.mock('@/lib/core-rules/browser', async original => ({
  ...(await original<typeof import('@/lib/core-rules/browser')>()),
  browserListPermissionsState: () => door.state,
  subscribeBrowserListPermissions: (listener: () => void) => {
    door.listeners.add(listener)
    return () => door.listeners.delete(listener)
  },
}))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => toastApi }))
vi.mock('@/lib/api', () => ({ apiGet }))
vi.mock('@/lib/sse-manager', () => ({ SSEManager: { onReconnection: () => () => undefined } }))
vi.mock('@/hooks/use-loaded-projects', () => {
  const none: never[] = []
  return { useLoadedProjects: () => none }
})

const { useTaskListState } = await import('@/hooks/task-manager/useTaskListState')
const { useTaskEditAccess } = await import('@/hooks/use-task-edit-access')

const me = { id: 'me' } as User
const session = { user: me }
const noop = () => undefined
const home = { id: 'home', name: 'Home', ownerId: 'me', privacy: 'PRIVATE', listMembers: [] } as unknown as TaskList
const milk = { id: 'milk', title: 'Buy milk', creatorId: 'someone', lists: [{ id: 'home' }] } as unknown as Task

function Page() {
  const { lists, setLists } = useTaskListState({
    effectiveSession: session, selectedListId: 'home', setSelectedListId: noop, setSelectedTaskId: noop, selectedTaskId: '',
  })
  React.useEffect(() => { setLists([home]) }, [setLists])
  const canEdit = useTaskEditAccess(me, lists)
  return <p>{canEdit(milk) ? 'may edit' : 'read-only'}</p>
}

describe('ADEV-1606: permission rules that arrive after the app is drawn', () => {
  beforeEach(() => { door.state = 'unavailable' })
  afterEach(() => {
    door.listeners.clear()
    installTestListPermissionsCore()
  })

  it('turns a remembered refusal into the real answer', async () => {
    setListPermissionsCore(null)
    render(<Page />)
    expect(await screen.findByText('read-only')).toBeTruthy()

    act(() => {
      installTestListPermissionsCore()
      door.state = 'ready'
      for (const listener of door.listeners) listener()
    })
    expect(screen.getByText('may edit')).toBeTruthy()
    // The load reads the saved rows first. Ending before it reaches the server, which never answers
    // here, let it set state after the DOM was gone and turned CI red (ADEV-1613).
    await waitFor(() => expect(apiGet).toHaveBeenCalled())
  })
})
