/**
 * ADEV-1009 (ADEV-997 remainder): the desktop list header draws what core's `surfaceHeader`
 * answers, by id — one view rotator (list -> messages -> board) in place of the List/Board picker
 * and the separate "show messages" icon, a full-screen control on a board beside the messages,
 * `copy` after the title of a featured list, and the density's control gap.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { buildTask, buildUser, buildTaskList } from '../fixtures/domain'
import { MainContent } from '@/components/TaskManager/MainContent/MainContent'
import { setChatPaneCollapsed } from '@/hooks/task-manager/useChatPaneCollapsed'
import { setBoardFullScreen } from '@/hooks/task-manager/useBoardFullScreen'
import type { Task, TaskList, User } from '@/types/task'

const mockUser: User = buildUser({ id: 'user-1', email: 'test@example.com', name: 'Test User', image: null, createdAt: new Date() })

const boardList: TaskList = buildTaskList({
  id: 'list-1',
  name: 'Astrid Web To-do',
  description: 'Astrid Web — Agent Workflow',
  color: '#3b82f6',
  ownerId: 'user-1',
  privacy: 'PRIVATE',
  publicListType: null,
  imageUrl: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  members: [],
  admins: [],
  tasks: [],
})

const mockTask: Task = buildTask({
  id: 'task-1',
  title: 'Test Task',
  description: '',
  completed: false,
  priority: 2,
  repeating: 'never',
  assigneeId: null,
  assignee: null,
  creatorId: 'user-1',
  creator: mockUser,
  lists: [boardList],
  comments: [],
  attachments: [],
  createdAt: new Date(),
  updatedAt: new Date(),
})

const defaultProps: any = {
  isMobile: false,
  mobileView: 'list' as const,
  is2Column: false,
  columnCount: 3,
  is3Column: true,
  selectedListId: 'list-1',
  lists: [boardList],
  allTasks: [mockTask],
  finalFilteredTasks: [mockTask],
  effectiveSession: { user: mockUser },
  availableUsers: [mockUser],
  isViewingFromFeatured: false,
  hasProjectBoard: true,
  taskViewMode: 'list' as const,
  onTaskViewModeChange: vi.fn(),
  newFilterState: {
    filters: { search: { trim: () => '' }, priority: null, assignee: null, dueDate: null, completed: null, sortBy: 'manual' },
    setPriority: vi.fn(),
    setAssignee: vi.fn(),
    setDueDate: vi.fn(),
    setCompleted: vi.fn(),
    setSortBy: vi.fn(),
    hasActiveFilters: false,
    clearAllFilters: vi.fn(),
  },
  selectedTaskId: '',
  showSettingsPopover: null,
  setShowSettingsPopover: vi.fn(),
  showLeaveListMenu: null,
  setShowLeaveListMenu: vi.fn(),
  editingListName: false,
  setEditingListName: vi.fn(),
  tempListName: '',
  setTempListName: vi.fn(),
  editingListDescription: false,
  setEditingListDescription: vi.fn(),
  tempListDescription: '',
  setTempListDescription: vi.fn(),
  quickTaskInput: '',
  setQuickTaskInput: vi.fn(),
  recentlyChangedList: false,
  isSessionReady: true,
  justReturnedFromTaskDetail: false,
  pullToRefresh: {
    isRefreshing: false,
    isPulling: false,
    canRefresh: false,
    pullDistance: 0,
    bindToElement: () => {},
    onTouchStart: vi.fn(),
    onTouchMove: vi.fn(),
    onTouchEnd: vi.fn(),
  },
  handleListImageClick: vi.fn(),
  handleEditListName: vi.fn(),
  handleSaveListName: vi.fn(),
  handleEditListDescription: vi.fn(),
  handleSaveListDescription: vi.fn(),
  handleLeaveList: vi.fn(),
  handleTaskClick: vi.fn(),
  handleUpdateTask: vi.fn(),
  handleLocalUpdateTask: vi.fn(),
  handleToggleTaskComplete: vi.fn(),
  handleDeleteTask: vi.fn(),
  handleQuickCreateTask: vi.fn(),
  handleCreateNewTask: vi.fn(),
  handleCopyList: vi.fn(),
  handleCopyTask: vi.fn(),
  closeTaskDetail: vi.fn(),
  handleTaskDragStart: vi.fn(),
  handleTaskDragHover: vi.fn(),
  handleTaskDragLeaveTask: vi.fn(),
  handleTaskDragHoverEnd: vi.fn(),
  handleTaskDragEnd: vi.fn(),
  activeDragTaskId: null,
  dragTargetTaskId: null,
  dragTargetPosition: null,
  manualSortActive: false,
  manualSortPreviewActive: false,
  canEditListSettingsMemo: () => true,
  getSelectedListInfo: () => ({ name: 'Astrid Web To-do', description: '' }),
  getPriorityColor: () => '#3b82f6',
  taskManagerRef: { current: null },
  isKeyboardScrollingRef: { current: false },
  onListUpdate: vi.fn(),
  onListDelete: vi.fn(),
}

const props = (extra: Record<string, unknown> = {}) => ({ ...defaultProps, ...extra })

describe("ADEV-1009: the list header draws core's surfaceHeader by id", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    act(() => {
      setChatPaneCollapsed(false)
      setBoardFullScreen(false)
    })
  })

  it('a list with a board has one rotator, not the List/Board picker, and a tap opens the board', () => {
    const onTaskViewModeChange = vi.fn()
    render(<MainContent {...props({ onTaskViewModeChange })} />)
    expect(screen.queryByTestId('header-list-board-toggle')).toBeNull()
    const rotator = screen.getByTestId('header-view-rotator')
    expect(rotator.getAttribute('data-next')).toBe('board')
    fireEvent.click(rotator)
    expect(onTaskViewModeChange).toHaveBeenCalledWith('board')
  })

  it('ADEV-1160: with the messages hidden their own icon shows them, and the rotator stays list/board', () => {
    act(() => setChatPaneCollapsed(true))
    render(<MainContent {...props({ hasProjectBoard: false })} />)
    expect(screen.queryByTestId('header-view-rotator')).toBeNull()
    const show = screen.getByTestId('header-show-messages')
    expect(screen.getAllByRole('button', { name: /show messages/i })).toEqual([show])
    fireEvent.click(show)
    expect(localStorage.getItem('astrid.chatPaneCollapsed')).toBe('0')
  })

  it('ADEV-1160: on a board with the messages hidden the rotator opens the list, not messages', () => {
    act(() => setChatPaneCollapsed(true))
    render(<MainContent {...props({ taskViewMode: 'board' })} />)
    expect(screen.getByTestId('header-view-rotator').getAttribute('data-next')).toBe('list')
    expect(screen.getByTestId('header-show-messages')).toBeTruthy()
  })

  it('a list with no board and its messages beside it has no rotator', () => {
    render(<MainContent {...props({ hasProjectBoard: false })} />)
    expect(screen.queryByTestId('header-view-rotator')).toBeNull()
  })

  it('a board with its messages beside it has a full-screen control that toggles', () => {
    render(<MainContent {...props({ taskViewMode: 'board' })} />)
    fireEvent.click(screen.getByRole('button', { name: /^full screen$/i }))
    expect(localStorage.getItem('astrid.boardFullScreen')).toBe('1')
    fireEvent.click(screen.getByRole('button', { name: /^exit full screen$/i }))
    expect(localStorage.getItem('astrid.boardFullScreen')).toBe('0')
  })

  it('the list view has no full-screen control', () => {
    render(<MainContent {...props()} />)
    expect(screen.queryByRole('button', { name: /full screen/i })).toBeNull()
  })

  it('a featured list shows copy after the title, and no gear', () => {
    const handleCopyList = vi.fn()
    const { container } = render(<MainContent {...props({ isViewingFromFeatured: true, canEditListSettingsMemo: () => false, handleCopyList })} />)
    const copy = container.querySelector('[data-testid="list-header-copy"]') as HTMLElement
    expect(copy).toBeTruthy()
    fireEvent.click(copy)
    expect(handleCopyList).toHaveBeenCalledWith('list-1')
    expect(container.querySelector('[data-settings-button="true"]')).toBeNull()
  })

  it('the control cluster spaces its controls by the density gap token', () => {
    const { container } = render(<MainContent {...props()} />)
    const gear = container.querySelector('[data-settings-button="true"]') as HTMLElement
    expect(gear.parentElement!.className).toContain('header-control-row')
  })
})
