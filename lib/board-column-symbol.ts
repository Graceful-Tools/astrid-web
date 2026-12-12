/**
 * Which symbol leads a board column's header (ADEV-500, ADEV-497, ADEV-512).
 *
 * astrid-core decides it: `astrid_rules::board::board_column_symbol`, the door's
 * `boardColumnSymbol` (register row DS41), shared with iOS, the Mac, Windows and Android. Inbox
 * and Done go by column kind; ready, doing, waiting and the results role go by column id, as the
 * id of a built-in column is its role. A custom column — or a renamed built-in, which keeps its id
 * and so keeps its symbol — has none, unless its name (or id) reads as
 * testing or experimenting (ADEV-818, `testing`): its title keeps the same start, with the symbol's slot empty.
 *
 * The browser door installs itself here once it has loaded (lib/core-rules/browser-board.ts, lazy,
 * so this file imports no door and costs the first load nothing, AWTD-1593). The table below
 * answers until then, on the server and in the first client render alike, and whenever the core
 * cannot answer. tests/lib/core-rules-board-column-symbol-adev-512.test.ts replays core's fixture
 * through both, so they cannot drift.
 */
import { RESULTS_STATUS_ROLE } from '@/lib/board-presets'
import { isDecidingColumnName } from '@/lib/empathy-art/rules'
import type { ProjectBoardColumn } from '@/lib/project-status'

export type BoardColumnSymbolName = 'ideas' | 'ready' | 'doing' | 'waiting' | 'results' | 'testing' | 'done'

type Column = Pick<ProjectBoardColumn, 'id' | 'kind'> & Partial<Pick<ProjectBoardColumn, 'name'>>
type RunJson = (request: string) => string

const SYMBOLS: readonly BoardColumnSymbolName[] = ['ideas', 'ready', 'doing', 'waiting', 'results', 'testing', 'done']

const SYMBOL_BY_COLUMN_ID: Record<string, BoardColumnSymbolName> = {
  ready: 'ready',
  doing: 'doing',
  waiting: 'waiting',
  [RESULTS_STATUS_ROLE]: 'results',
}

/** The fail-safe: what core answers, kept here for when it cannot be asked. */
export function boardColumnSymbolFallback(column: Column): BoardColumnSymbolName | null {
  if (column.kind === 'inbox') return 'ideas'
  if (column.kind === 'done') return 'done'
  const builtIn = SYMBOL_BY_COLUMN_ID[column.id]
  if (builtIn) return builtIn
  // A column someone added whose name (or role) reads as testing or experimenting (ADEV-818).
  return isDecidingColumnName(column.name) || isDecidingColumnName(column.id) ? 'testing' : null
}

let door: RunJson | null = null
const answered = new Map<string, BoardColumnSymbolName | null>()

/** Ask `runJson` (the loaded browser door) from now on; null goes back to the table. */
export function setBoardColumnSymbolCore(runJson: RunJson | null): void {
  door = runJson
  answered.clear()
}

function askCore(column: Column): BoardColumnSymbolName | null | undefined {
  if (!door) return undefined
  try {
    const reply = JSON.parse(door(JSON.stringify({ kind: 'boardColumnSymbol', id: column.id, columnKind: column.kind, name: column.name }))) as {
      ok?: boolean
      value?: unknown
    }
    if (reply.ok !== true) return undefined
    if (reply.value === null) return null
    return SYMBOLS.includes(reply.value as BoardColumnSymbolName) ? (reply.value as BoardColumnSymbolName) : undefined
  } catch {
    return undefined
  }
}

export function boardColumnSymbol(column: Column): BoardColumnSymbolName | null {
  const key = `${column.kind}:${column.id}:${column.name ?? ''}`
  if (answered.has(key)) return answered.get(key) ?? null
  const fromCore = askCore(column)
  if (fromCore === undefined) return boardColumnSymbolFallback(column)
  answered.set(key, fromCore)
  return fromCore
}
