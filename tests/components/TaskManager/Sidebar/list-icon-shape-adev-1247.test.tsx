import { render } from '@testing-library/react'
import { vi, describe, it, expect } from 'vitest'
import { ListItem } from '@/components/TaskManager/Sidebar/ListItem'

const baseList = {
  id: 'list-1',
  name: 'Inbox',
  description: '',
  color: '#000',
  privacy: 'PRIVATE' as const,
  createdAt: new Date(),
  updatedAt: new Date(),
  ownerId: 'owner-1',
  owner: { id: 'owner-1', email: 'owner@example.com', name: 'Owner', createdAt: new Date() },
  tasks: [],
  admins: [],
  members: [],
  listMembers: [],
  isFavorite: false
}

function iconClass(list: typeof baseList & { imageUrl?: string | null }) {
  const { container } = render(
    <ListItem list={list} selectedListId="other" isMobile={false} taskCount={0} onClick={vi.fn()} />
  )
  return container.querySelector('img')!.className
}

// ADEV-1247: a list with a stored default image (made on web) and one without (made on iOS)
// drew different shapes in the sidebar.
describe('ADEV-1247 sidebar list icon shape', () => {
  it('draws the default icon with the same shape and size whether or not the list stores an image', () => {
    const withoutImage = iconClass({ ...baseList })
    const withDefaultImage = iconClass({ ...baseList, imageUrl: '/icons/default_list_1.png' })
    expect(withDefaultImage).toBe(withoutImage)
  })
})
