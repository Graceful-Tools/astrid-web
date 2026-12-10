/**
 * AWTD-1582 (web half of iOS AITD-613): a list row shows the task's board
 * column as a coloured pill — and nothing for a task on no board.
 * ADEV-721 (web half of ADEV-720): and only in a view of a board the task is on.
 * The same cases as astrid-ios TaskBoardStatusPillTests, so the platforms cannot drift.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  boardStatusClass,
  boardStatusNameKey,
  taskBoardStatus,
  type BoardStatusProject,
  type BoardStatusSource,
} from '@/lib/task-board-status'
import en from '@/lib/i18n/locales/en.json'

const project: BoardStatusProject = { id: 'p1', lists: [{ id: 'l1' }] }

type Column = { id: string; name: string; kind: string }
const DEFAULT_COLUMNS: Column[] = [
  { id: 'ready', name: 'Ready', kind: 'status' },
  { id: 'doing', name: 'Doing', kind: 'status' },
  { id: 'waiting', name: 'Waiting', kind: 'status' },
]

/** The view of board `projectId` (what useBoardRowContext hands a board-backed list). */
function viewing(projectId: string, columns: Column[] = DEFAULT_COLUMNS): BoardStatusSource['board'] {
  return { projectId, columns }
}

/** Defaults to viewing p1, the board `project` and `task()` sit on. */
function status(t: Parameters<typeof taskBoardStatus>[0], projects: BoardStatusProject[] = [], extra: BoardStatusSource = {}) {
  return taskBoardStatus(t, { projects, board: viewing('p1'), ...extra })
}

function task(overrides: { lists?: Array<{ id: string; projectId?: string | null }>; statusRole?: string | null; completed?: boolean } = {}) {
  return { lists: [{ id: 'l1' }], statusRole: null, completed: false, ...overrides }
}

describe('taskBoardStatus (AWTD-1582)', () => {
  it('AWTD-1582: a task on no board has no pill', () => {
    expect(status(task({ lists: [{ id: 'groceries' }] }), [project])).toBeNull()
    expect(status(task({ lists: [{ id: 'groceries' }], completed: true }), [project])).toBeNull()
    expect(status(task({ lists: [] }), [project])).toBeNull()
  })

  it('AWTD-1582: each built-in column has its own kind', () => {
    expect(status(task(), [project])?.kind).toBe('inbox')
    expect(status(task({ statusRole: '' }), [project])?.kind).toBe('inbox')
    expect(status(task({ statusRole: 'ready' }), [project])?.kind).toBe('ready')
    expect(status(task({ statusRole: 'doing' }), [project])?.kind).toBe('doing')
    expect(status(task({ statusRole: 'waiting' }), [project])?.kind).toBe('waiting')
  })

  it('AWTD-1582: a completed board task is Done whatever its role', () => {
    expect(status(task({ statusRole: 'doing', completed: true }), [project])?.kind).toBe('done')
    expect(status(task({ completed: true }), [project])?.kind).toBe('done')
  })

  it("AWTD-1582: a list's own projectId puts the task on a board before projects load", () => {
    const result = status(task({ lists: [{ id: 'l9', projectId: 'p9' }], statusRole: 'ready' }), [], { board: viewing('p9') })
    expect(result).toEqual({ kind: 'ready', boardName: null })
  })

  it("AWTD-1582: a renamed column shows the board's name; a custom one its name", () => {
    const columns = [
      { id: 'ready', name: 'Up next', kind: 'status' },
      { id: 'custom-review', name: 'Review', kind: 'status' },
    ]
    expect(status(task({ statusRole: 'ready' }), [project], { board: viewing('p1', columns) })).toEqual({ kind: 'ready', boardName: 'Up next' })
    expect(status(task({ statusRole: 'custom-review' }), [project], { board: viewing('p1', columns) })).toEqual({ kind: 'custom', boardName: 'Review' })
  })

  it('AWTD-1582: a custom column with no known name draws nothing — never a raw role', () => {
    expect(status(task({ statusRole: 'custom-review' }), [project])).toBeNull()
  })

  it('AWTD-1582: built-in names are i18n keys that exist; colours are token classes', () => {
    for (const kind of ['inbox', 'ready', 'doing', 'waiting', 'done'] as const) {
      const key = boardStatusNameKey(kind)!
      expect(key).toBe(`board.status.${kind}`)
      expect((en as { board: { status: Record<string, string> } }).board.status[kind]).toBeTruthy()
      expect(boardStatusClass(kind)).toBe(`board-status-pill board-status-solid board-status-${kind}`)
    }
    expect(boardStatusNameKey('custom')).toBeNull()
  })

  it('ADEV-761: the row pill is a solid status-fill with status-fill-text, not the 15% wash', () => {
    const css = readFileSync(join(process.cwd(), 'styles/components.css'), 'utf8')
    const rule = css.match(/\.board-status-solid\s*\{[^}]*\}/)?.[0] ?? ''
    expect(rule).toContain('var(--astrid-status-fill-text)')
    expect(rule).toContain('rgb(var(--board-status-fill))')
    for (const kind of ['inbox', 'ready', 'doing', 'waiting', 'done', 'custom']) {
      expect(css).toContain(`.board-status-solid.board-status-${kind}`)
      expect(css).toContain(`var(--astrid-status-fill-${kind})`)
    }
  })

  it("AWTD-1582: a synced list's projectId finds the board for a member who is not a project member", () => {
    const status_ = taskBoardStatus(task({ statusRole: 'doing' }), { lists: [{ id: 'l1', projectId: 'p7' }], projects: [], board: viewing('p7') })
    expect(status_).toEqual({ kind: 'doing', boardName: null })
  })

  it('AWTD-1582: a present projectId is authoritative, null included, over a cached project', () => {
    // l1 was detached from p1; the cached projects still list it.
    expect(taskBoardStatus(task(), { lists: [{ id: 'l1', projectId: null }], projects: [project], board: viewing('p1') })).toBeNull()
    expect(status(task({ lists: [{ id: 'l1', projectId: null }] }), [project])).toBeNull()
    // Moved to p2: viewing p1 no longer shows the task's pill.
    const p2 = { id: 'p2', lists: [] }
    expect(taskBoardStatus(task({ statusRole: 'ready' }), { lists: [{ id: 'l1', projectId: 'p2' }], projects: [project, p2], board: viewing('p1') })).toBeNull()
    expect(taskBoardStatus(task({ statusRole: 'ready' }), { lists: [{ id: 'l1', projectId: 'p2' }], projects: [project, p2], board: viewing('p2') })?.kind).toBe('ready')
  })

  it("AWTD-1582: on a board being viewed, that board's column names win", () => {
    const other = { id: 'p1', lists: [{ id: 'l1' }] }
    const viewed = { id: 'p2', lists: [{ id: 'l2' }] }
    const t = task({ lists: [{ id: 'l1' }, { id: 'l2' }], statusRole: 'ready' })
    const board = viewing('p2', [{ id: 'ready', name: 'Approved', kind: 'status' }])
    expect(taskBoardStatus(t, { projects: [other, viewed], board })?.boardName).toBe('Approved')
    // An unrenamed column on the viewed board uses the localized built-in name.
    const plain = viewing('p2', [{ id: 'ready', name: 'Ready', kind: 'status' }])
    expect(taskBoardStatus(t, { projects: [other, viewed], board: plain })).toEqual({ kind: 'ready', boardName: null })
  })

  it('AWTD-1582: a built-in renamed back to its own name reads as the built-in, as on the board', () => {
    const columns = [{ id: 'ready', name: 'Ready', kind: 'status' }]
    expect(status(task({ statusRole: 'ready' }), [project], { board: viewing('p1', columns) })).toEqual({ kind: 'ready', boardName: null })
  })
})

describe('taskBoardStatus only in a view of its own board (ADEV-721)', () => {
  const t = task({ statusRole: 'doing' })

  it('ADEV-721: a view with no board (My Tasks, a plain list) draws nothing, even for a board task', () => {
    expect(taskBoardStatus(t, { projects: [project] })).toBeNull()
    expect(taskBoardStatus(t, { projects: [project], board: null })).toBeNull()
    expect(taskBoardStatus(task({ completed: true }), { projects: [project], board: null })).toBeNull()
    expect(taskBoardStatus(task(), { projects: [project], board: null })).toBeNull()
  })

  it("ADEV-721: another board's list draws nothing", () => {
    expect(taskBoardStatus(t, { projects: [project], board: viewing('p2') })).toBeNull()
    expect(taskBoardStatus(task({ completed: true }), { projects: [project], board: viewing('p2') })).toBeNull()
  })

  it("ADEV-721: the task's own board's list still draws the pill", () => {
    expect(taskBoardStatus(t, { projects: [project], board: viewing('p1') })).toEqual({ kind: 'doing', boardName: null })
  })
})
