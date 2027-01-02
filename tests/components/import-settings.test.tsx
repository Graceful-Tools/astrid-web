/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const api = vi.hoisted(() => ({ apiPost: vi.fn() }))
vi.mock('@/lib/api', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/api')>()), ...api }))
vi.mock('@/hooks/use-project-mode', () => ({ useProjectMode: () => false }))

import { ApiError } from '@/lib/api'
import ImportSettings from '@/components/Settings/ImportSettings'
import SettingsHub from '@/components/Settings/SettingsHub'

const PLAN = {
  format: 'csv',
  total: 4,
  alreadyImported: 1,
  toCreate: 3,
  sampleTitles: ['Buy milk', 'Call Ann'],
  listsToCreate: ['Errands'],
  listsExisting: ['Home'],
  unmatchedAssignees: ['ann@x.com'],
  warnings: ['Row 4: skipped, no title.'],
}
const answer = (body: unknown) => ({ json: async () => body })
const refused = (status: number, error: string) =>
  new ApiError('failed', status, '/api/v1/import/tasks', { error }, null)

const choose = (content = 'title\nBuy milk', name = 'tasks.csv') => {
  const file = new File([content], name, { type: 'text/csv' })
  // jsdom's File has no text() in some versions; the browser's does.
  Object.defineProperty(file, 'text', { value: async () => content })
  fireEvent.change(screen.getByTestId('import-file'), { target: { files: [file] } })
}
const open = () => render(<ImportSettings onNavigate={() => {}} />)

describe('ADEV-1733 Settings > Import tasks', () => {
  beforeEach(() => {
    api.apiPost.mockReset()
  })

  it('has a row in the settings hub', () => {
    const onNavigate = vi.fn()
    render(<SettingsHub onNavigate={onNavigate} />)
    fireEvent.click(screen.getByText('Import tasks'))
    expect(onNavigate).toHaveBeenCalledWith('import')
  })

  it('shows what a file would create and writes nothing until Import is pressed', async () => {
    api.apiPost.mockResolvedValueOnce(answer(PLAN))
    open()
    choose()
    const preview = await screen.findByTestId('import-preview')
    for (const text of ['Tasks to add: 3', 'Buy milk', 'and 1 more', 'skipped: 1', 'Errands', 'Home', 'ann@x.com', 'Row 4: skipped, no title.']) {
      expect(preview.textContent).toContain(text)
    }
    expect(api.apiPost.mock.calls.map(c => c[1].dryRun)).toEqual([true])

    api.apiPost.mockResolvedValueOnce(answer({ ...PLAN, created: 2, failed: [{ line: 3, error: 'No access' }] }))
    fireEvent.click(screen.getByTestId('import-confirm'))
    const result = await screen.findByTestId('import-result')
    expect(api.apiPost).toHaveBeenLastCalledWith('/api/v1/import/tasks', {
      format: 'csv',
      content: 'title\nBuy milk',
      dryRun: false,
    })
    expect(result.textContent).toContain('Tasks added: 2')
    expect(result.textContent).toContain('Row 3: No access')
    expect(screen.queryByTestId('import-confirm')).toBeNull()
  })

  it('checks the same file again when the kind of file changes', async () => {
    api.apiPost.mockResolvedValue(answer(PLAN))
    open()
    choose()
    await screen.findByTestId('import-preview')
    fireEvent.click(screen.getByRole('radio', { name: 'Linear export' }))
    await waitFor(() => expect(api.apiPost).toHaveBeenCalledTimes(2))
    expect(api.apiPost.mock.calls[1][1]).toMatchObject({ format: 'linear', dryRun: true })
    await screen.findByTestId('import-preview')
  })

  it('offers no Import when everything is already here', async () => {
    api.apiPost.mockResolvedValueOnce(answer({ ...PLAN, toCreate: 0, sampleTitles: [], listsToCreate: [], alreadyImported: 4 }))
    open()
    choose()
    expect(await screen.findByText('Everything in this file is already here.')).toBeTruthy()
    expect(screen.queryByTestId('import-confirm')).toBeNull()
  })

  it("says the server's reason when it refuses a file", async () => {
    api.apiPost.mockRejectedValueOnce(refused(400, 'The CSV needs a "title" column (or "name" / "task").'))
    open()
    choose('foo\nbar')
    expect((await screen.findByRole('alert')).textContent).toContain('needs a "title" column')
  })

  it('says an interrupted import can be run again', async () => {
    api.apiPost.mockResolvedValueOnce(answer(PLAN)).mockRejectedValueOnce(refused(504, 'timeout'))
    open()
    choose()
    fireEvent.click(await screen.findByTestId('import-confirm'))
    expect((await screen.findByRole('alert')).textContent).toContain('Choose the same file again')
    expect(screen.queryByTestId('import-confirm')).toBeNull()
  })

  it('refuses an empty file without asking the server', async () => {
    open()
    choose('  ')
    expect((await screen.findByRole('alert')).textContent).toContain('empty')
    expect(api.apiPost).not.toHaveBeenCalled()
  })
})
