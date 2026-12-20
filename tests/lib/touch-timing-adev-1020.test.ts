import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { LONG_PRESS_MS, SEARCH_DEBOUNCE_MS } from '@/lib/touch-timing'
import { TASK_SEARCH_DEBOUNCE_MS } from '@/lib/task-search-client'

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

// ADEV-1020 (W5, W14, W23): one number per behaviour, not one per surface.
describe('ADEV-1020: shared touch and search timings', () => {
  it('task search uses the shared debounce', () => {
    expect(TASK_SEARCH_DEBOUNCE_MS).toBe(SEARCH_DEBOUNCE_MS)
  })

  it.each([
    'hooks/use-task-search.ts',
    'components/user-picker.tsx',
  ])('%s takes the shared debounce rather than its own literal', (file) => {
    const src = read(file)
    expect(src).not.toMatch(/const SEARCH_DEBOUNCE_MS = \d+/)
    expect(src).toContain('@/lib/touch-timing')
  })

  it.each([
    'components/project-status-board.tsx',
    'components/TaskManager/Sidebar/SidebarContextMenu.tsx',
  ])('%s uses the shared long-press constant', (file) => {
    const src = read(file)
    expect(src).not.toMatch(/const LONG_PRESS_MS = \d+/)
    expect(src).toContain('LONG_PRESS_MS')
    expect(src).toContain('@/lib/touch-timing')
  })

  it('the board no longer hard-codes 280', () => {
    expect(read('components/project-status-board.tsx')).not.toMatch(/\}, 280\)/)
  })

  it('MainContent asks isIPadDevice instead of its own UA regex', () => {
    const src = read('components/TaskManager/MainContent/MainContent.tsx')
    expect(src).not.toContain('/iPad/.test')
    expect(src).toContain('isIPadDevice')
  })

  it('the shared values are the audit picks', () => {
    expect(LONG_PRESS_MS).toBe(500)
    expect(SEARCH_DEBOUNCE_MS).toBe(300)
  })
})
