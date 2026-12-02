/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-530 — adding and removing board rows from list settings saves through
 * PUT /api/v1/projects/:id/board-rows, the same choice the board's own "Add list" saves.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TaskList } from '@/types/task'
import { BoardRowsSection } from '@/components/list-admin/BoardRowsSection'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => api)

function list(id: string, name: string, projectId: string | null = null): TaskList {
  return { id, name, projectId, color: '#000', ownerId: 'u1', privacy: 'PRIVATE', listType: 'regular' } as unknown as TaskList
}

const lists = [list('web', 'Web', 'p1'), list('ios', 'iOS', 'p1'), list('groceries', 'Groceries')]

const json = (body: unknown) => ({ ok: true, json: async () => body }) as Response

beforeEach(() => {
  api.apiGet.mockReset()
  api.apiPut.mockReset()
  api.apiGet.mockImplementation(async (url: string) =>
    url.endsWith('/board-rows') ? json({ listIds: ['web'] }) : json({ lists }),
  )
  api.apiPut.mockResolvedValue(json({}))
})

describe('BoardRowsSection (ADEV-530)', () => {
  it('shows the saved rows and offers the lists that are not rows yet', async () => {
    render(<BoardRowsSection projectId="p1" />)
    expect(await screen.findByTestId('board-row-web')).toHaveTextContent('Web')
    expect(screen.queryByTestId('board-row-ios')).toBeNull()
    expect(screen.getByTestId('board-row-add-ios')).toHaveTextContent('iOS')
    expect(screen.getByTestId('board-row-add-groceries')).toBeInTheDocument()
    expect(screen.queryByTestId('board-row-add-web')).toBeNull()
  })

  it('adding a row saves the new choice on the server and draws it', async () => {
    render(<BoardRowsSection projectId="p1" />)
    await screen.findByTestId('board-row-web')

    fireEvent.click(screen.getByTestId('board-row-add-ios'))

    await waitFor(() => expect(api.apiPut).toHaveBeenCalledWith('/api/v1/projects/p1/board-rows', { listIds: ['web', 'ios'] }))
    expect(await screen.findByTestId('board-row-ios')).toBeInTheDocument()
  })

  it('removing a row saves without it', async () => {
    render(<BoardRowsSection projectId="p1" />)
    fireEvent.click(await screen.findByTestId('board-row-remove-web'))

    await waitFor(() => expect(api.apiPut).toHaveBeenCalledWith('/api/v1/projects/p1/board-rows', { listIds: [] }))
    await waitFor(() => expect(screen.queryByTestId('board-row-web')).toBeNull())
  })
})
