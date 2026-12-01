/**
 * Which symbol leads a board column's header (ADEV-500, ADEV-497, ADEV-512).
 *
 * astrid-core decides it: `astrid_rules::board::board_column_symbol`, the door's
 * `boardColumnSymbol` (register row DS41), shared with iOS, the Mac, Windows and Android. Inbox
 * and Done go by column kind; ready, doing, waiting and the results role go by column id, as the
 * id of a built-in column is its role. A custom column — or a renamed built-in, which keeps its id
 * and so keeps its symbol — has none: its title keeps the same start, with the symbol's slot empty.
 *
 * The table below is only the fail-safe, for a page drawn before the browser door has loaded (the
 * server answers through the Node package, so the first client render must agree with it) and for a
 * door that cannot answer. tests/lib/core-rules-board-column-symbol-adev-512.test.ts replays core's
 * fixture through both, so they cannot drift.
 */
import { RESULTS_STATUS_ROLE } from '@/lib/board-presets'
import { coreRulesDoor, type RunJson } from '@/lib/core-rules/agent-connections'
import type { ProjectBoardColumn } from '@/lib/project-status'

export type BoardColumnSymbolName = 'ideas' | 'ready' | 'doing' | 'waiting' | 'results' | 'done'

type Column = Pick<ProjectBoardColumn, 'id' | 'kind'>

const SYMBOLS: readonly BoardColumnSymbolName[] = ['ideas', 'ready', 'doing', 'waiting', 'results', 'done']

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
  return SYMBOL_BY_COLUMN_ID[column.id] ?? null
}

/** Tests replace the door: a function to ask, null for none, or undefined to use the real doors. */
let testDoor: RunJson | null | undefined
const answered = new Map<string, BoardColumnSymbolName | null>()

function askCore(column: Column): BoardColumnSymbolName | null | undefined {
  const door = testDoor !== undefined ? testDoor : coreRulesDoor('boardColumnSymbol')
  if (!door) return undefined
  try {
    const reply = JSON.parse(door(JSON.stringify({ kind: 'boardColumnSymbol', id: column.id, columnKind: column.kind }))) as {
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
  const key = `${column.kind}:${column.id}`
  if (answered.has(key)) return answered.get(key) ?? null
  const fromCore = askCore(column)
  if (fromCore === undefined) return boardColumnSymbolFallback(column)
  answered.set(key, fromCore)
  return fromCore
}

/** Tests only: forget core's answers and ask through `door` (undefined: the real doors). */
export function resetBoardColumnSymbolForTests(door?: RunJson | null): void {
  testDoor = door
  answered.clear()
}
