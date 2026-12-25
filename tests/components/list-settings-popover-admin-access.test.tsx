import { describe, it, expect, vi } from 'vitest'
import { buildUser } from '../fixtures/domain'
import { buildTaskList } from '../fixtures/domain'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ListSettingsPopover } from '@/components/list-settings-popover'
import type { TaskList, User } from '@/types/task'

// Mock the ListAdminSettings component
vi.mock('@/components/list-admin-settings', () => ({
  ListAdminSettings: () => <div data-testid="admin-settings-content">Admin Settings Content</div>
}))

// Mock the other tab components
vi.mock('@/components/list-sort-and-filters', () => ({
  ListSortAndFilters: () => <div data-testid="sort-filters-content">Sort & Filters Content</div>
}))

vi.mock('@/components/list-membership', () => ({
  ListMembership: () => <div data-testid="membership-content">Membership Content</div>
}))

const mockList: TaskList = buildTaskList({
  id: 'test-list-123',
  name: 'Test List',
  description: 'A test list',
  privacy: 'PRIVATE',
  ownerId: 'owner-123',
  createdAt: new Date(),
  updatedAt: new Date(),
  members: [],
  tasks: [],
  isVirtual: false,
  filterCompletion: 'incomplete',
  defaultPriority: 0,
  defaultIsPrivate: true,
  defaultRepeating: 'never',
  defaultDueDate: 'none'
})

const mockUser: User = buildUser({
  id: 'user-123',
  name: 'Test User',
  email: 'test@example.com',
  image: null,
  createdAt: new Date(),
})

const mockOwnerUser: User = buildUser({
  id: 'owner-123',
  name: 'Owner User',
  email: 'owner@example.com',
  image: null,
  createdAt: new Date(),
})

const defaultProps = {
  list: mockList,
  currentUser: mockUser,
  availableUsers: [mockUser, mockOwnerUser],
  onUpdate: vi.fn(),
  onDelete: vi.fn(),
  onLeave: vi.fn(),
  onEditName: vi.fn(),
  onEditImage: vi.fn(),
  open: true,
  onOpenChange: vi.fn(),
  children: <div>Trigger</div>
}

describe('ListSettingsPopover Admin Access Control', () => {
  it('should show Admin Settings tab for users with admin access', () => {
    render(
      <ListSettingsPopover
        {...defaultProps}
        canEditSettings={true}
      />
    )

    // Admin Settings tab should be visible
    expect(screen.getByRole('tab', { name: 'Admin' })).toBeInTheDocument()

    expect(screen.getByRole('tab', { name: 'Members' })).toBeInTheDocument()
  })

  it.each([true, false])('ADEV-1233: opens on Filters, as the iPad does (can edit: %s)', (canEditSettings) => {
    render(<ListSettingsPopover {...defaultProps} canEditSettings={canEditSettings} />)

    expect(screen.getAllByRole('tab')[0]).toHaveTextContent('Filters')
    expect(screen.getByRole('tab', { name: 'Filters' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('sort-filters-content')).toBeInTheDocument()
    // Filters are the viewer's own while the other tabs are the list's, so the tab says so (aa4e7eb0).
    expect(screen.getByText(/only you see these/i)).toBeInTheDocument()
    // One way in: the header no longer links to a second Sort & Filters panel.
    expect(screen.queryByRole('button', { name: /sort & filters/i })).not.toBeInTheDocument()
  })

  it('ADEV-1233: the tabs are plain text in a pill, as the iPad draws them', () => {
    render(<ListSettingsPopover {...defaultProps} canEditSettings={true} />)

    const tablist = screen.getByRole('tablist')
    expect(tablist).toHaveClass('rounded-full')
    expect(tablist.querySelector('svg')).toBeNull()
  })

  it('ADEV-1233: the modal is the size of the iPad sheet, not the whole window', () => {
    render(<ListSettingsPopover {...defaultProps} canEditSettings={true} />)

    expect(screen.getByTestId('settings-modal-card')).toHaveClass('sm:max-w-xl')
  })

  it('should hide Admin Settings tab for users without admin access', () => {
    render(
      <ListSettingsPopover
        {...defaultProps}
        canEditSettings={false}
      />
    )

    // Admin Settings tab should NOT be visible
    expect(screen.queryByRole('tab', { name: 'Admin' })).not.toBeInTheDocument()

    expect(screen.getByRole('tab', { name: 'Members' })).toBeInTheDocument()
  })

  it('should not render AdminSettings component for non-admin users', () => {
    render(
      <ListSettingsPopover
        {...defaultProps}
        canEditSettings={false}
      />
    )

    // AdminSettings content should not be rendered
    expect(screen.queryByTestId('admin-settings-content')).not.toBeInTheDocument()
  })

  it('should render AdminSettings component for admin users', async () => {
    const user = userEvent.setup()

    render(
      <ListSettingsPopover
        {...defaultProps}
        canEditSettings={true}
      />
    )

    // Click on Admin Settings tab
    const adminTab = screen.getByRole('tab', { name: 'Admin' })
    await user.click(adminTab)

    // AdminSettings content should be rendered
    expect(screen.getByTestId('admin-settings-content')).toBeInTheDocument()
  })

  it('shows the tabs this viewer has, in the iPad\'s order', () => {
    const labels = () => screen.getAllByRole('tab').map(tab => tab.textContent)
    const { rerender } = render(
      <ListSettingsPopover
        {...defaultProps}
        canEditSettings={true}
      />
    )

    expect(labels()).toEqual(['Filters', 'Members', 'Insights', 'Admin', 'Project & Agents'])

    rerender(
      <ListSettingsPopover
        {...defaultProps}
        canEditSettings={false}
      />
    )

    // Insights is for every viewer (AWTD-1329); Admin and Project & Agents are for editors.
    expect(labels()).toEqual(['Filters', 'Members', 'Insights'])

    rerender(
      <ListSettingsPopover
        {...defaultProps}
        list={{ ...defaultProps.list, isVirtual: true }}
        canEditSettings={false}
      />
    )

    // A saved filter has no tasks of its own to report on (AWTD-1329).
    expect(labels()).toEqual(['Filters', 'Members'])
  })

  it('should show correct header title based on admin access', () => {
    const { rerender } = render(
      <ListSettingsPopover
        {...defaultProps}
        canEditSettings={true}
      />
    )

    // With admin access, should show "List Settings"
    expect(screen.getByText('List Settings')).toBeInTheDocument()

    rerender(
      <ListSettingsPopover
        {...defaultProps}
        canEditSettings={false}
      />
    )

    // Without admin access, should show "List Details"
    expect(screen.getByText('List Details')).toBeInTheDocument()
  })
})