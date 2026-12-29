/**
 * What a board shows: its columns, the cards in each and their order (ADEV-1477).
 *
 * One answer for every board layout, drawn by `components/board-columns.tsx`. Which column a card is
 * in is `getTaskProjectColumnId`'s call, not this file's.
 *
 * Pure and client-safe.
 */
import type { Task, TaskList } from '@/types/task'
import { sortTasksForList } from '@/lib/task-sort'
import { getTaskProjectColumnId, type ProjectBoardColumn } from '@/lib/project-status'
import { sortDoneColumnTasks } from '@/lib/board-done-column'
import { filterDoneSince, type DoneSince } from '@/lib/board-done-since'
import { floatAttentionFirst } from '@/lib/task-attention'

/** Column id → that column's cards, in order. */
export type BoardCells = Record<string, Task[]>

/**
 * Cards, already in their list's order, put into columns. Done is newest-completed first whatever
 * the list's sort, the same on every client (lib/board-done-column.ts).
 */
export function boardCells(sorted: readonly Task[], columns: ProjectBoardColumn[]): BoardCells {
  const cells: BoardCells = Object.fromEntries(columns.map(column => [column.id, [] as Task[]]))
  for (const task of sorted) cells[getTaskProjectColumnId(task, columns)]?.push(task)
  for (const column of columns) {
    if (column.kind === 'done') cells[column.id] = sortDoneColumnTasks(cells[column.id])
  }
  return cells
}

export interface BoardSwimlane {
  list: TaskList
  /** The row's cards by column, sorted the list's way. */
  cells: BoardCells
  total: number
}

/**
 * Group cards into rows × columns. A card on two row lists shows in both rows.
 * Done is not cut to the row list's "recently completed" window: the board's
 * Done period bounds it (ADEV-191).
 */
export function buildSwimlanes(
  rows: TaskList[],
  tasks: Task[],
  columns: ProjectBoardColumn[],
): BoardSwimlane[] {
  return rows.map(list => {
    // `tasks` are already the ones the project's filters keep (lib/project-view-filters.ts).
    const inRow = tasks.filter(task => task.lists?.some(member => member.id === list.id))
    const manualOrder = Array.isArray(list.manualSortOrder)
      ? (list.manualSortOrder as unknown[]).filter((id): id is string => typeof id === 'string')
      : undefined
    const sorted = sortTasksForList(inRow, list.sortBy || 'auto', manualOrder)

    return { list, cells: boardCells(sorted, columns), total: sorted.length }
  })
}

export interface PresentedColumn {
  column: ProjectBoardColumn
  /** The cards drawn, in order. The header counts these. */
  tasks: Task[]
  /** Their ids: what Shift+click reaches. Built once per column, never per card (ADEV-1470). */
  columnIds: string[]
}

/**
 * The columns as drawn. The Done period filters the cards as well as the count (ADEV-133), and Inbox
 * and Ready cards the server put in front of a person come first (lib/task-attention.ts).
 */
export function presentBoardColumns(
  columns: ProjectBoardColumn[],
  cells: BoardCells,
  doneSince: DoneSince,
): PresentedColumn[] {
  return columns.map(column => {
    const cell = cells[column.id] ?? []
    const tasks = column.kind === 'done'
      ? filterDoneSince(cell, doneSince)
      : column.kind === 'inbox' || column.id === 'ready' ? floatAttentionFirst(cell) : cell
    return { column, tasks, columnIds: tasks.map(task => task.id) }
  })
}
