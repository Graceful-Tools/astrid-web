/**
 * `get_my_tasks`: the person's own open tasks across every list (ADEV-1364).
 * A thin proxy over GET /api/v1/users/me/open-tasks, which owns the rules.
 */

import type { ChatRequester } from "./list-chat"
import { toolJson } from "./compact-projection"

export const MY_TASKS_TOOLS = [
  {
    name: "get_my_tasks",
    description:
      "Get the signed-in person's own open tasks across ALL their lists, in a short form. Use it for questions such as \"what is due today?\" or \"what are my most important tasks?\"; no list ID is needed. overdueOrDueToday and laterOrNoDate are each sorted by priority (3 high, 2 medium, 1 low, 0 none), then due date, with a total. For what matters most today, weigh both parts, not only the dates: about (how the description starts), needsYou (it is waiting on the person), blocksOthers (how many open tasks wait for it) and status. A task with status waiting or with waitsForOthers cannot be worked on yet. When total is more than the tasks shown, pass a higher limit for the rest.",
    inputSchema: {
      type: "object",
      properties: {
        timeZone: {
          type: "string",
          description:
            "The person's IANA time zone, e.g. America/New_York, which decides what \"today\" is. Default: the zone saved in their settings.",
        },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Most tasks in each part. Default 30." },
        listId: { type: "string", description: "Only the person's tasks in this list. Omit for all lists." },
      },
    },
  },
] as const

export function isMyTasksTool(name: string): boolean {
  return MY_TASKS_TOOLS.some(tool => tool.name === name)
}

export async function callMyTasksTool(client: ChatRequester, rawArgs: unknown) {
  const args = (rawArgs ?? {}) as Record<string, unknown>
  const params = new URLSearchParams()
  for (const key of ["timeZone", "limit", "listId"]) {
    if (args[key] !== undefined) params.set(key, String(args[key]))
  }
  const query = params.toString()
  const { meta: _meta, ...tasks } = await client.makeRequest<Record<string, unknown>>(
    `/api/v1/users/me/open-tasks${query ? `?${query}` : ""}`,
  )
  return { content: [{ type: "text", text: toolJson(tasks, true) }] }
}
