import { isSystemListId } from "@/lib/list-permissions"
import type { parseTaskInput } from "@/lib/parse-task-input"

type Parsed = ReturnType<typeof parseTaskInput>

/**
 * Quick-add's parser, loaded when a task is created rather than with the task view: it carries the
 * keyword tables for every language (lib/parse-task-input.ts). If the chunk cannot be fetched
 * (offline, a stale deploy), the line is taken as written, which is what turning smart parsing
 * off does, so a task is never lost to a failed download.
 */
export async function parseTaskInputLazy(...args: Parameters<typeof parseTaskInput>): Promise<Parsed> {
  const parser = await import("@/lib/parse-task-input").catch(() => null)
  if (parser) return parser.parseTaskInput(...args)
  const [input, selectedListId] = args
  return {
    title: input.trim(),
    dueDateTime: undefined,
    priority: undefined,
    assigneeId: undefined,
    listIds: selectedListId && !isSystemListId(selectedListId) ? [selectedListId] : [],
    isPrivate: undefined,
    repeating: undefined,
    customRepeatingData: null,
  } as Parsed
}
