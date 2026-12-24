/**
 * Pure helpers for `scripts/file-ios-task.ts` (ADEV-1217).
 *
 * The iOS board is found by id, not name: it was renamed from "Astrid iOS To-do" to
 * "iOS To-do" and the name lookup failed every handoff. A board that is not visible to
 * the caller is still `null`, so the script writes nothing.
 */

export const IOS_BOARD_ID = process.env.ASTRID_IOS_LIST_ID || 'aa41c1a3-bd63-4c6d-9b87-42c6e0aafa36'

type BoardList = { id: string; name?: string }

/** The iOS board out of a `GET /api/v1/lists` body, or null when the caller cannot see it. */
export function findIosBoard(listsBody: unknown): BoardList | null {
  const body = (listsBody as { lists?: unknown })?.lists ?? listsBody
  const lists = (Array.isArray(body) ? body : []) as BoardList[]
  return lists.find(list => list?.id === IOS_BOARD_ID) ?? null
}

export const FILE_IOS_TASK_USAGE =
  'Usage: npx tsx scripts/file-ios-task.ts "<title>" ["<description>"] [-p 0-3] [--from <taskId> --agent <mailbox>] [--dry-run]'

export function parseFileIosTaskArgs(argv: string[]) {
  const args = [...argv]
  let priority = 1
  let dryRun = false
  let help = false
  let from: string | null = null

  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--priority' || args[i] === '-p') && args[i + 1]) {
      priority = parseInt(args[i + 1], 10)
      args.splice(i, 2)
      i--
    } else if (args[i] === '--agent' && args[i + 1]) {
      // Read by agentSignature (scripts/lib/agent-author.ts); not a positional.
      args.splice(i, 2)
      i--
    } else if (args[i] === '--from' && args[i + 1]) {
      from = args[i + 1]
      args.splice(i, 2)
      i--
    } else if (args[i] === '--dry-run') {
      dryRun = true
      args.splice(i, 1)
      i--
    } else if (args[i] === '--help' || args[i] === '-h') {
      help = true
      args.splice(i, 1)
      i--
    }
  }

  return { title: args[0] || '', description: args[1] || '', priority, dryRun, from, help }
}
