/**
 * ADEV-156, ADEV-1477, ADEV-1499 — every board layout renders one card and one column, through one
 * renderer. No board file declares its own markup or behaviour, so they cannot drift again.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8')
const RENDERER = 'components/board-columns.tsx'
const BOARDS = ['components/project-status-board.tsx', 'components/projects/ProjectBoard.tsx']

describe('ADEV-156: every board renders the shared BoardColumn and BoardCard', () => {
  it('only the one column renderer mounts a BoardColumn or a BoardCard (ADEV-1499)', () => {
    const mounts = ['components', 'app'].flatMap(root =>
      readdirSync(join(process.cwd(), root), { recursive: true, encoding: 'utf8' })
        .filter(file => file.endsWith('.tsx'))
        .map(file => `${root}/${file}`)
        .filter(file => /<(BoardColumn|BoardCard)\b/.test(read(file))))
    expect(mounts).toEqual([RENDERER])
    expect(read(RENDERER)).toMatch(/<BoardColumn\b/)
    expect(read(RENDERER)).toMatch(/<BoardCard\b/)
  })

  it.each(BOARDS)('%s draws through the one column renderer and assembles nothing itself (ADEV-1477)', (file) => {
    const source = read(file)
    expect(source).toMatch(/<BoardColumns\b/)
    expect(source).toMatch(/presentBoardColumns\(/)
    expect(source).toMatch(/useBoardCardActions\(/)
    expect(source).not.toMatch(/<TaskOptionsSheet\b/)
    expect(source).not.toMatch(/filterDoneSince|floatAttentionFirst|resolveProjectColumnMove|taskOptionsSheetOpens/)
  })

  it.each(BOARDS)('%s declares no card or column markup of its own', (file) => {
    const source = read(file)
    expect(source).not.toMatch(/board-column flex/)
    expect(source).not.toMatch(/task-card board-card/)
    expect(source).not.toMatch(/<TaskRowContent/)
    expect(source).not.toMatch(/<AstridEmptyState/)
    expect(source).not.toMatch(/onDragStart/)
  })

  it('the project board gets Done-since, the Done sort, live filters and the column art', () => {
    const board = read('components/projects/ProjectBoard.tsx')
    expect(board).toMatch(/useDoneSince\(/)
    // The project's own saved filters; what they do is project-filters-adev-1442.test.tsx.
    expect(board).toMatch(/filterProjectViewTasks\(/)
    // The Done period and sort are the shared presentation's, for every layout alike (ADEV-1477);
    // the empty-state art is the shared column's.
    expect(board).toMatch(/buildSwimlanes\(/)
    expect(read('lib/board-presentation.ts')).toMatch(/filterDoneSince\(/)
    expect(read('lib/board-presentation.ts')).toMatch(/sortDoneColumnTasks/)
    expect(read('components/board-column.tsx')).toMatch(/empathyBoardArt\(/)
  })
})
