/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-904 — a project's view had no way to reopen a hidden sidebar. A list's header draws the
 * "Show sidebar" hamburger while the desktop sidebar is collapsed (ADEV-487, ADEV-847), but a
 * project renders ProjectBoard, whose control row never had it: hide the sidebar on a project and
 * the only way back was another list. The project's control row now carries the same button, only
 * while the sidebar is collapsed, and not where the mobile header already has its own hamburger.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import type { TaskList } from '@/types/task'

vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'project_mode' }),
}))
vi.mock('@/lib/brand/capabilities', () => ({ CAPABILITIES: { projectMode: true } }))

const projects = vi.hoisted(() => [
  { id: 'p1', name: 'Astrid', customStates: [], lists: [{ id: 'web' }] },
])
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => projects),
  peekLoadedProjects: vi.fn(() => projects),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  updateLoadedProject: vi.fn(),
  __clearLoadedProjectsCache: vi.fn(),
}))

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => api)

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { setProjectViewCore } from '@/lib/project-view'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { setSidebarCollapsed } from '@/hooks/task-manager/useSidebarCollapsed'

const web = {
  id: 'web',
  name: 'Web',
  color: '#000',
  ownerId: 'u1',
  privacy: 'PRIVATE',
  listType: 'regular',
  projectId: 'p1',
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as TaskList

const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body }) as Response

function renderBoard(overrides: Record<string, unknown> = {}) {
  return render(
    <ProjectBoard
      projectId="p1"
      projectName="Astrid"
      lists={[web]}
      allTasks={[]}
      currentUser={{ id: 'u1' } as never}
      onUpdateTask={vi.fn()}
      onCreateTask={vi.fn(async () => 'new-id')}
      {...overrides}
    />,
  )
}

beforeEach(() => {
  window.localStorage.clear()
  act(() => setSidebarCollapsed(false))
  api.apiGet.mockReset()
  api.apiPut.mockReset()
  api.apiPut.mockResolvedValue(jsonResponse({}))
  api.apiGet.mockResolvedValue(jsonResponse({ listIds: null }))
  const core = loadCoreRules()
  if (!core) throw new Error('packages/astrid-rules did not load')
  setProjectViewCore(core.runJson)
})
afterEach(() => {
  act(() => setSidebarCollapsed(false))
  setProjectViewCore(null)
})

describe('ADEV-904: a project view can reopen a collapsed sidebar', () => {
  it('shows no "Show sidebar" button while the sidebar is open', async () => {
    renderBoard()
    await screen.findByTestId('project-view-controls')
    expect(screen.queryByRole('button', { name: 'Show sidebar' })).toBeNull()
  })

  it('shows "Show sidebar" in the project header while the sidebar is collapsed, and it reopens it', async () => {
    act(() => setSidebarCollapsed(true))
    renderBoard()
    const button = await screen.findByRole('button', { name: 'Show sidebar' })
    expect(screen.getByTestId('project-header-sidebar-toggle')).toContainElement(button)
    fireEvent.click(button)
    expect(screen.queryByRole('button', { name: 'Show sidebar' })).toBeNull()
  })

  it('leaves it to the mobile header, which has its own hamburger', async () => {
    act(() => setSidebarCollapsed(true))
    renderBoard({ headerHasControls: true })
    await screen.findByTestId('project-board')
    // ADEV-911: the top header carries the controls, so there is no second row at all.
    expect(screen.queryByTestId('project-view-controls')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show sidebar' })).toBeNull()
  })
})
