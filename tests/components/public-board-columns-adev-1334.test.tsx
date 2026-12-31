/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1334: on a public board, someone outside the project saw only the built-in columns, and a
 * card in a custom column sat under Ideas/Inbox.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import { buildTask, buildTaskList } from '../fixtures/domain'
import { ProjectStatusBoard } from '@/components/project-status-board'
import { __clearProjectCustomStatesCache } from '@/hooks/useProjectCustomStates'
import { refreshLoadedProjects } from '@/lib/client-projects'
import { shareListBoardStates } from '@/lib/list-board-states'

const REVIEW = [{ role: 'custom-review', name: 'Review', order: 0 }]
const list = buildTaskList({ id: 'list-1', name: 'Roadmap', projectId: 'project-1', listType: 'regular' })
const card = buildTask({ id: 'task-1', title: 'Check the copy', statusRole: 'custom-review', lists: [list] })

function viewerProjects(projects: unknown[] | null) {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: projects !== null, status: projects ? 200 : 500, json: async () => ({ projects }),
  })))
}

function renderBoard() {
  return render(
    <ProjectStatusBoard
      allTasks={[card]}
      lists={[list]}
      selectedListId="list-1"
      currentUser={null}
      onUpdateTask={() => {}}
      onCreateTask={async () => null}
    />,
  )
}

const columnOfCard = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[data-column-kind]')].find(column =>
    column.textContent?.includes('Check the copy'),
  )

beforeEach(() => __clearProjectCustomStatesCache())
afterEach(() => vi.unstubAllGlobals())

describe('ADEV-1334 a public board seen from outside its project', () => {
  it('draws the custom column and puts its card there', async () => {
    viewerProjects([])
    shareListBoardStates({ projectId: 'project-1', boardStates: REVIEW })
    const { container } = renderBoard()
    await act(async () => { await refreshLoadedProjects() })
    expect(columnOfCard(container)?.textContent).toContain('Review')
    expect(columnOfCard(container)?.dataset.columnKind).toBe('status')
  })

  it('keeps the columns when the projects read fails', async () => {
    viewerProjects(null)
    shareListBoardStates({ projectId: 'project-1', boardStates: REVIEW })
    const { container } = renderBoard()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(columnOfCard(container)?.textContent).toContain('Review')
  })

  it('follows a list that arrives after the board is drawn', async () => {
    viewerProjects([])
    const { container } = renderBoard()
    await act(async () => { await refreshLoadedProjects() })
    expect(columnOfCard(container)?.dataset.columnKind).toBe('inbox')
    act(() => shareListBoardStates({ projectId: 'project-1', boardStates: REVIEW }))
    await waitFor(() => expect(columnOfCard(container)?.dataset.columnKind).toBe('status'))
  })

  it("lets a member's own project win over the list's copy", async () => {
    viewerProjects([{ id: 'project-1', customStates: [{ role: 'custom-review', name: 'Sign-off', order: 0 }] }])
    shareListBoardStates({ projectId: 'project-1', boardStates: REVIEW })
    const { container } = renderBoard()
    await waitFor(() => expect(columnOfCard(container)?.textContent).toContain('Sign-off'))
  })
})

describe('ADEV-1624 a list opened from the sidebar, where no page read brought its columns', () => {
  /** Answers the projects read and the open list's own read; returns how often the list was read. */
  function server(projects: unknown[], boardStates: unknown) {
    let listReads = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const isList = String(url).includes('/api/v1/lists/list-1')
      if (isList) listReads += 1
      const body = isList
        ? { list: { id: 'list-1', projectId: 'project-1', privacy: 'PRIVATE', boardStates }, meta: {} }
        : { projects }
      return { ok: true, status: 200, json: async () => body }
    }))
    return () => listReads
  }

  it('reads them from the list, once', async () => {
    const listReads = server([], REVIEW)
    const { container, unmount } = renderBoard()
    await waitFor(() => expect(columnOfCard(container)?.dataset.columnKind).toBe('status'))
    expect(columnOfCard(container)?.textContent).toContain('Review')
    unmount()
    renderBoard()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(listReads()).toBe(1)
  })

  it("does not ask for them when the project is the reader's own", async () => {
    const listReads = server([{ id: 'project-1', customStates: REVIEW }], REVIEW)
    const { container } = renderBoard()
    await waitFor(() => expect(columnOfCard(container)?.dataset.columnKind).toBe('status'))
    expect(listReads()).toBe(0)
  })
})
