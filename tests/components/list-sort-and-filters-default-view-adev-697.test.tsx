import { describe, expect, it, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { ListSortAndFilters } from '@/components/list-sort-and-filters'
import { ListDefaultViewContext } from '@/hooks/list-default-view-context'
import type { TaskList, User } from '@/types/task'

/**
 * ADEV-697 (web half of ADEV-694) — the list's default view in the Sort & Filters panel.
 *
 * One new control, "make this the default for everyone", for the people core says may set it,
 * and hidden when they already follow the default. The existing clear control returns to the
 * list's default instead of to "no filters".
 */

const user = (id: string) => ({ id, email: `${id}@example.com`, name: id }) as unknown as User
const OWNER = user('owner-1')
const MEMBER = user('member-1')

function makeList(overrides: Partial<TaskList> = {}): TaskList {
  return {
    id: 'list-1',
    name: 'Test',
    privacy: 'PRIVATE',
    owner: OWNER,
    ownerId: OWNER.id,
    listMembers: [{ userId: MEMBER.id, role: 'member', user: MEMBER }],
    ...overrides,
  } as unknown as TaskList
}

function renderPanel(currentUser: User, list: TaskList, onDefaultView = vi.fn(async () => {}), onUpdate = vi.fn()) {
  const utils = render(
    <ListDefaultViewContext.Provider value={onDefaultView}>
      <ListSortAndFilters list={list} currentUser={currentUser} onUpdate={onUpdate} />
    </ListDefaultViewContext.Provider>,
  )
  return { ...utils, onDefaultView, onUpdate }
}

describe('ADEV-697 — make this the default for everyone', () => {
  it('is offered to an owner who has a view of their own', () => {
    const { getByTestId } = renderPanel(OWNER, makeList({ followsDefaultView: false, sortBy: 'priority' }))
    expect(getByTestId('make-default-view-button')).toBeTruthy()
  })

  it('sends the set action for this list', () => {
    const { getByTestId, onDefaultView } = renderPanel(OWNER, makeList({ followsDefaultView: false }))
    fireEvent.click(getByTestId('make-default-view-button'))
    expect(onDefaultView).toHaveBeenCalledWith('list-1', 'set')
  })

  it('is not offered to a member', () => {
    const { queryByTestId } = renderPanel(MEMBER, makeList({ followsDefaultView: false }))
    expect(queryByTestId('make-default-view-button')).toBeNull()
  })

  it("is hidden when the owner's view already is the default", () => {
    const { queryByTestId } = renderPanel(OWNER, makeList({ followsDefaultView: true }))
    expect(queryByTestId('make-default-view-button')).toBeNull()
  })

  it('is not offered where the host cannot set a default', () => {
    const { queryByTestId } = render(
      <ListSortAndFilters list={makeList({ followsDefaultView: false })} currentUser={OWNER} onUpdate={vi.fn()} />,
    )
    expect(queryByTestId('make-default-view-button')).toBeNull()
  })
})

describe('ADEV-697 — clearing returns to the list default', () => {
  it('asks the server to return the caller to the default, writing no filters of its own', () => {
    const { getByText, onDefaultView, onUpdate } = renderPanel(
      MEMBER,
      makeList({ followsDefaultView: false, filterPriority: '3' }),
    )
    fireEvent.click(getByText('Clear All'))
    expect(onDefaultView).toHaveBeenCalledWith('list-1', 'return')
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('offers it to a member whose own view shows no filters, so they can get back to a default that has some', () => {
    const { getByText } = renderPanel(MEMBER, makeList({ followsDefaultView: false }))
    expect(getByText('Clear All')).toBeTruthy()
  })

  it('has nothing to clear for someone already on the default', () => {
    const { queryByText } = renderPanel(MEMBER, makeList({ followsDefaultView: true, filterPriority: '3' }))
    expect(queryByText('Clear All')).toBeNull()
  })

  it('still clears to no filters on a list from a server that does not say', () => {
    const { getByText, onDefaultView, onUpdate } = renderPanel(MEMBER, makeList({ filterPriority: '3' }))
    fireEvent.click(getByText('Clear All'))
    expect(onDefaultView).not.toHaveBeenCalled()
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ filterPriority: 'all' }))
  })
})
