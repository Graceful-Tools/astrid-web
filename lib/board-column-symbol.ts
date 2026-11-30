/**
 * Which symbol leads a board column's header (ADEV-500, ADEV-497; iOS
 * `BoardColumnSymbol.forColumn`, ADEV-483).
 *
 * Inbox and Done go by column kind; ready, doing, waiting and the results role go by column
 * id, as the id of a built-in column is its role. A custom column — or a renamed built-in,
 * which keeps its id and so keeps its symbol — has none for any other id: its title keeps the
 * same start, with the symbol's slot left empty.
 */
import { RESULTS_STATUS_ROLE } from '@/lib/board-presets'
import type { ProjectBoardColumn } from '@/lib/project-status'

export type BoardColumnSymbolName = 'ideas' | 'ready' | 'doing' | 'waiting' | 'results' | 'done'

const SYMBOL_BY_COLUMN_ID: Record<string, BoardColumnSymbolName> = {
  ready: 'ready',
  doing: 'doing',
  waiting: 'waiting',
  [RESULTS_STATUS_ROLE]: 'results',
}

export function boardColumnSymbol(column: Pick<ProjectBoardColumn, 'id' | 'kind'>): BoardColumnSymbolName | null {
  if (column.kind === 'inbox') return 'ideas'
  if (column.kind === 'done') return 'done'
  return SYMBOL_BY_COLUMN_ID[column.id] ?? null
}
