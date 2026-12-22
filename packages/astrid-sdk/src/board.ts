/**
 * Resolve a loop's board by NAME (AWTD-1267). Moved from astrid-web's
 * scripts/lib/board-by-name.ts (ADEV-83), which re-exports it.
 *
 * A board id is account data. A hardcoded or stale one fails silently by
 * returning an empty board, which reads exactly like "nothing to do" — so the
 * loops name their board and look the id up on every run, and a name that is
 * not on the account is an error, never an empty result.
 *
 * "Astrid " is optional (ADEV-1083): Jon renamed the web board to "Web To-do"
 * and every `--board web` / `--spill-board web` call failed, which stopped the
 * Windows loop at its queue check. The full name still wins when both exist.
 */

export const BOARDS = ['web', 'ios', 'windows', 'android'] as const
export type Board = (typeof BOARDS)[number]

export const BOARD_LIST_NAMES: Record<Board, string> = {
  web: 'Astrid Web To-do',
  ios: 'Astrid iOS To-do',
  windows: 'Astrid Windows To-do',
  android: 'Astrid Android To-do',
}

type BoardList = { id: string; name?: string }

/** Pick the board out of a `GET /api/v1/lists` body, or throw. */
export function findBoardList(listsBody: unknown, board: Board): BoardList {
  const name = BOARD_LIST_NAMES[board]
  const shortName = name.replace(/^Astrid /, '')
  const body = (listsBody as { lists?: unknown })?.lists ?? listsBody
  const lists = (Array.isArray(body) ? body : []) as BoardList[]
  const named = (wanted: string) => lists.filter(list => list?.name === wanted)
  const full = named(name)
  const matches = full.length ? full : named(shortName)
  if (matches.length > 1) throw new Error(`Multiple lists named "${matches[0].name}" found — pass an explicit --list id.`)
  const found = matches[0]
  if (!found) throw new Error(`No list named "${name}" found (nor "${shortName}") — refusing to run unscoped.`)
  return found
}

export type BoardTarget =
  | { kind: 'list'; listId: string }
  | { kind: 'board'; board: Board }

/**
 * `--list <id>` or `--board <name>`, at most one. Neither is `null`: no board
 * pass, which the caller may or may not accept.
 */
export function parseBoardTarget(args: { list?: string; board?: string }): BoardTarget | null {
  if (args.list && args.board) throw new Error('Pass --list <listId> or --board <name>, not both.')
  if (args.list) return { kind: 'list', listId: args.list }
  if (args.board === undefined) return null
  if (!BOARDS.includes(args.board as Board)) {
    throw new Error(`Unknown board "${args.board}". Expected one of: ${BOARDS.join(', ')}`)
  }
  return { kind: 'board', board: args.board as Board }
}
