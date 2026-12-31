/**
 * ADEV-895: add a list inside a project uses the same modal as All Lists. ADEV-1582: the project's
 * people are on the new list by being in the project, so they are not copied onto it as seats of
 * their own, which would survive their removal from the project.
 */
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useAddListInProject } from '@/hooks/use-add-list-in-project'

const NEW_LIST = { name: 'Launch', description: '', memberEmails: [] }

describe('adding a list in a project (ADEV-895, ADEV-1582)', () => {
  it('opens the modal with nobody filled in, and creates the list in the project', async () => {
    const show = vi.fn()
    const create = vi.fn(async () => {})
    const { result } = renderHook(() => useAddListInProject(show, create))
    act(() => result.current.openAddListInProject('p1'))
    expect(show).toHaveBeenCalledWith(true)
    expect(result.current.addListModalProps).not.toHaveProperty('initialMemberEmails')
    await result.current.addListModalProps.onCreateList(NEW_LIST)
    expect(create).toHaveBeenCalledWith({ ...NEW_LIST, projectId: 'p1' })
  })

  it('forgets the project once closed', async () => {
    const create = vi.fn(async () => {})
    const { result } = renderHook(() => useAddListInProject(vi.fn(), create))
    act(() => result.current.openAddListInProject('p1'))
    act(() => result.current.addListModalProps.onClose())
    await result.current.addListModalProps.onCreateList(NEW_LIST)
    expect(create).toHaveBeenCalledWith(NEW_LIST)
  })
})
