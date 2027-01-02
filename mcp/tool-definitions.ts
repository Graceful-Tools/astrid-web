/**
 * The tool schemas the OAuth MCP server advertises (AWTD-871 extraction).
 *
 * Module-level rather than inline in the ListTools handler so the contract is
 * assertable without standing up a transport. A field the handlers forward but
 * the schema hides is a field no agent will ever send, so the schema is the
 * thing worth pinning (tasks 86b5fbbf, ee44bc35).
 *
 * In its OWN file because mcp-server-oauth.ts is on the oversized-files ratchet
 * and this is the piece with the clearest seam: 280 lines of pure declaration
 * next to the transport, the OAuth client and fifteen handlers. It is also the
 * half that gets edited most — every new tool parameter lands here — so keeping
 * it here means the next parameter costs nothing against the budget.
 *
 * `mcp-server-oauth.ts` re-exports OAUTH_MCP_TOOLS, so importers and the
 * schema-parity test do not need to know it moved.
 */

import { MIN_TASK_PRIORITY, MAX_TASK_PRIORITY } from "../lib/task-priority"
// Declared beside their handler (AWTD-1086); listed here so this stays the one
// array every surface advertises.
import { BLOCKER_TOOLS } from "./blockers"
import { ATTACHMENT_TOOLS } from "./task-attachments"
import { LIST_TOOLS } from "./list-tools"
import { ORCHESTRATION_TOOLS } from "./orchestration-policy-tool"
import { DECISION_EVIDENCE_TOOLS } from "./decision-evidence-tool"
import { PROJECT_GOALS_TOOLS } from "./project-goals-tool"
import { GOAL_SIGNALS_TOOLS } from "./goal-signals-tool"
import { MY_TASKS_TOOLS } from "./my-tasks-tool"
import { PROJECT_MEMBERS_TOOLS } from "./project-members-tool"

/**
 * The Decision and trade-off grid formats, short enough for a tool description (AWTD-1531).
 * Most agents learn the format only from here. Full guide: docs/DECISIONS.md.
 */
// Opt-in smaller reads (AWTD-1553). Absent means today's full, pretty-printed output.
const COMPACT_PROPERTY = {
  type: "boolean",
  description:
    "Return one-line JSON with descriptions truncated (a marker says how much was cut; get_task has the rest). Default false: full output.",
}
const MAX_DESCRIPTION_PROPERTY = {
  type: "number",
  description: "With compact: keep this many characters of each description. Default 600.",
}

const DECISION_FORMAT_HINT =
  "To ask a person to choose, write a Decision: a paragraph starting **Decision:**, then a list whose items start with a bold number (- **1.** Ship today (recommended) / - **2.** Wait). " +
  "The apps draw cards numbered 1, 2, 3; a tap posts \"1 — Ship today\" as the reply. Recommend exactly one option, keep option text short, and use it for any question with 2–5 discrete answers. " +
  "To weigh options, add a trade-off grid (a traffic light): a table with options as rows (numbered to match, \"1. Lisbon\") and 3–5 criteria as columns, which the apps letter A, B, C; every cell is a rating (-- disqualifying, - poor, ~ mixed or unknown, + good, ++ decisive) plus a concrete reason, a number or duration where you can, e.g. \"+ 3h drive\". " +
  "++ decisive means that cell alone is a reason to choose the option and -- disqualifying means it alone rules the option out: both are a high bar, so use them rarely. " +
  "Always include a \"Do nothing\" option, honestly assessed. Put the recommendation first, in one sentence naming the option number and the trade-off accepted (\"We recommend #2, accepting …\"). Never add a score or total column or count colours: the grid shows the trade-off, the person decides. " +
  "Define each criterion in a bold-term list under the table. Put examples of the format in a code block. End a handback with the AGENT-HANDBACK: <mailbox> line."

export const OAUTH_MCP_TOOLS = [
      {
        name: "get_lists",
        description: "Find the task lists the authenticated user can open, by name. Returns each list's id and name, with total and hasMore. Pass full: true for everything about them, including the description agents read as instructions.",
        inputSchema: {
          type: "object",
          properties: {
            search: { type: "string", description: "Part of the list's name, in any case. Omit for all lists." },
            limit: {
              type: "integer",
              minimum: 1,
              maximum: 1000,
              description: "Maximum lists to return (default 100; no limit with full).",
            },
            full: {
              type: "boolean",
              description: "Return whole lists: description, members, settings. Large, so pass search too.",
              default: false,
            },
          },
        },
      },
      {
        name: "get_tasks",
        description: "Get a page of incomplete tasks from a specific list (or default list). For the person's own tasks across all lists, use get_my_tasks. Returns tasks, meta, nextCursor and hasMore. While hasMore is true, pass nextCursor as cursor with the same filters to fetch the next page. For agent work selection, prefer get_agent_queue.",
        inputSchema: {
          type: "object",
          properties: {
            listId: {
              type: "string",
              description: "ID of the list to get tasks from (optional, uses default list if not provided)",
            },
            includeCompleted: {
              type: "boolean",
              description: "Include completed tasks as well as incomplete tasks. Default false: only incomplete tasks.",
              default: false,
            },
            statusRole: {
              type: "string",
              description: "Filter by board role (ready, doing, waiting, or a custom role). Use none for Inbox.",
            },
            assigneeId: {
              type: "string",
              description: "Filter by assignee user ID.",
            },
            assigneeEmail: {
              type: "string",
              description: "Filter by assignee email (case-insensitive).",
            },
            priority: {
              type: "integer",
              minimum: MIN_TASK_PRIORITY,
              maximum: MAX_TASK_PRIORITY,
              description: "Filter by task priority.",
            },
            limit: {
              type: "integer",
              minimum: 1,
              maximum: 1000,
              description: "Maximum tasks per page (default 100). Check hasMore even with a large limit.",
            },
            cursor: {
              type: "string",
              description: "Omit or use an empty string for the first page; otherwise pass nextCursor from the previous response. Pages use updatedAt/id order.",
            },
          },
        },
      },
      {
        name: "get_agent_queue",
        description:
          "Get the tasks queued for an agent identity right now — Ready, assigned to that agent, and past any start date. This is the call a scheduled loop makes: work everything it returns, then stop. Returns empty:true when there is nothing to do, with a `hint` naming the condition that is unmet — most often tasks assigned to the agent that nobody set to Ready. Surface that hint instead of reporting a bare empty queue. runnable.reasons says why there is work: \"ready\" (the queue) or \"attention\" (unanswered human replies in attention, which want an answer even when the queue is empty). runnable.incomplete means part of the read was cut off: report it, but it is not work by itself. If you do not use the board columns at all, pass requireReady: false so unstatused tasks queue too. On a board you keep for your own agents, pass includeUnassigned: true with listId so unassigned Ready tasks queue as well.",
        inputSchema: {
          type: "object",
          properties: {
            agent: {
              type: "string",
              description:
                "Which agent identity this harness is — a mailbox (claude, codex, copilot, openai, gemini) or a full agent address. Required: guessing would claim another harness's work.",
            },
            listId: {
              type: "string",
              description:
                "Scope the queue to one list/board (optional). Use it when different boards are worked by different harnesses.",
            },
            requireReady: {
              type: "boolean",
              description:
                "Must a task be in Ready to queue? Default true. Pass false if you do not use the board: a task with NO status queues as well, so assignment alone is enough. It relaxes only that — Waiting, Doing and a project's custom states are still never queued, so parking a blocked task in Waiting keeps stopping the loop from re-reading it.",
              default: true,
            },
            includeUnassigned: {
              type: "boolean",
              description:
                "Also queue UNASSIGNED Ready tasks on the board named by listId (required with this). Default false. Use it on a board you keep for your own agents, where Ready is the hand-off; claim a task before working it, since an unassigned task is open to any agent. Only boards you own or are a member of, only Ready — Doing, Waiting and unstatused tasks never queue this way.",
              default: false,
            },
            spillListIds: {
              type: "array",
              items: { type: "string" },
              description:
                "Later boards, in order, whose Ready work an IDLE device may take (listId is home and always comes first). Offered only when home has no queue and no attention, the other board's oldest eligible Ready task has waited past its threshold (45 minutes by default), and the task's needs fit `capabilities`. Each queue item carries `board` (home or spill); `spill.boards` says why each board was or was not offered.",
            },
            capabilities: {
              type: "array",
              items: { type: "string" },
              description:
                "What this machine has, e.g. xcode, node, cargo, windows, android, prod-read. A spilled task's declared needs ([mac], NEEDS-MAC:, [core], LONG-RUN, [needs:a,b], a NEEDS: line) must all be listed.",
            },
            compact: COMPACT_PROPERTY,
            maxDescriptionChars: MAX_DESCRIPTION_PROPERTY,
          },
          required: ["agent"],
        },
      },
      {
        name: "get_task",
        description: "Get detailed information about a specific task",
        inputSchema: {
          type: "object",
          properties: {
            taskId: {
              type: "string",
              description: "Task id (uuid) or identifier such as AWTD-1007",
            },
            compact: COMPACT_PROPERTY,
            maxDescriptionChars: MAX_DESCRIPTION_PROPERTY,
          },
          required: ["taskId"],
        },
      },
      {
        name: "create_task",
        description: "Create a new task in a list",
        inputSchema: {
          type: "object",
          properties: {
            listId: {
              type: "string",
              description:
                "ID of the list to create the task in. Optional only when a default list is configured; a task that resolves to no list is rejected rather than created invisible.",
            },
            listIds: {
              type: "array",
              items: { type: "string" },
              description:
                "IDs of the lists to create the task in, for callers that want more than one. Takes precedence over listId.",
            },
            title: {
              type: "string",
              description: "Task title",
            },
            description: {
              type: "string",
              description:
                "Task description (markdown). A trade-off grid renders in colour here too; Decision cards are drawn only in comments.",
            },
            priority: {
              type: "number",
              minimum: 0,
              maximum: 3,
              description: `Task priority (${MIN_TASK_PRIORITY}-${MAX_TASK_PRIORITY})`,
            },
            dueDateTime: {
              type: "string",
              format: "date-time",
              description: "Due date and time",
            },
            repeating: {
              type: "string",
              enum: ["never", "daily", "weekly", "monthly", "yearly", "custom"],
              description:
                "How the task repeats. Use this instead of scheduling a cron for recurring work.",
            },
            repeatingData: {
              type: "object",
              description:
                'Custom repeat pattern, required when repeating is "custom" and ignored otherwise. Shape is CustomRepeatingPattern from types/repeating.ts, e.g. { type: "custom", unit: "weeks", interval: 1, endCondition: "never", weekdays: ["monday"] }.',
            },
            repeatFrom: {
              type: "string",
              enum: ["DUE_DATE", "COMPLETION_DATE"],
              description:
                "Whether the next occurrence is measured from the due date or the completion date. Defaults to COMPLETION_DATE, which pushes the slot later every time a run is late; scheduled work usually wants DUE_DATE.",
            },
            assigneeId: {
              type: ["string", "null"],
              description:
                "Who owns the task. Takes a user id, an agent identity such as \"ai-agent-claude\", or null for explicitly unassigned. Assigning to an agent mailbox may activate the hosted runtime unless that mailbox is polling-only.",
            },
            statusRole: {
              type: ["string", "null"],
              description:
                "Board column. \"ready\" is the one get_agent_queue requires: a task is queued for an agent only when it is BOTH assigned to that agent and ready. null means Inbox. \"waiting\" needs a wait condition: a future dueDateTime or waitOnTaskId (or a blocker already attached); without one the call fails with WAITING_NEEDS_CONDITION. Waiting on a person is not Waiting: leave it in Inbox (null) assigned to them.",
            },
            keepAssignee: {
              type: "boolean",
              description:
                "Only with statusRole \"waiting\": keep the assignee. By default a task that enters Waiting is unassigned (waiting is not anyone's work).",
            },
            waitOnTaskId: {
              type: "string",
              description:
                "A task id or identifier this task waits on; attached as a blocker in the same call. With statusRole \"waiting\" it is the wait condition.",
            },
            isAllDay: {
              type: "boolean",
              description: "Treat dueDateTime as a day rather than a moment.",
            },
            reminderTime: {
              type: "string",
              format: "date-time",
              description: "When to remind.",
            },
            reminderType: {
              type: "string",
              enum: ["push", "email", "both"],
              description: "How to remind.",
            },
            isPrivate: {
              type: "boolean",
              description: "Private to you rather than visible to the list. Defaults to true.",
            },
          },
          required: ["title"],
          // Anything not listed here is an error rather than a silent strip
          // (task ba84653c). See mcp/task-schemas.ts for why.
          additionalProperties: false,
        },
      },
      {
        name: "update_task",
        description: "Update an existing task",
        inputSchema: {
          type: "object",
          properties: {
            taskId: {
              type: "string",
              description: "Task id (uuid) or identifier such as AWTD-1007",
            },
            agent: {
              type: "string",
              description:
                "The agent mailbox writing this — \"claude\", \"copilot\", \"codex\", … Pass it when this server has not yet called get_agent_queue in this session, or the write is signed with the OAuth client owner's name instead of the agent's (AWTD-1311). Pass \"me\" to sign as the authenticated user on purpose. A mailbox that cannot be resolved is refused, never silently signed as the caller.",
            },
            title: {
              type: "string",
              description: "New task title",
            },
            description: {
              type: "string",
              description:
                "New task description (markdown). A trade-off grid renders in colour here too; Decision cards are drawn only in comments.",
            },
            priority: {
              type: "number",
              minimum: 0,
              maximum: 3,
              description: `New priority (${MIN_TASK_PRIORITY}-${MAX_TASK_PRIORITY})`,
            },
            completed: {
              type: "boolean",
              description: "Mark as completed/incomplete",
            },
            closedReason: {
              type: ["string", "null"],
              enum: ["canceled", "duplicate", "not_planned", null],
              description:
                "Close the task as NOT done (won't-do): \"canceled\", \"duplicate\" or \"not_planned\". Sets completed and records why, so it never reads as finished work. With completed: false the task stays open and the reason is dropped. null clears the reason and does not reopen the task.",
            },
            dueDateTime: {
              type: "string",
              format: "date-time",
              description: "New due date and time",
            },
            repeating: {
              type: "string",
              enum: ["never", "daily", "weekly", "monthly", "yearly", "custom"],
              description:
                "How the task repeats. Use this instead of scheduling a cron for recurring work.",
            },
            repeatingData: {
              type: "object",
              description:
                'Custom repeat pattern, required when repeating is "custom" and ignored otherwise. Shape is CustomRepeatingPattern from types/repeating.ts, e.g. { type: "custom", unit: "weeks", interval: 1, endCondition: "never", weekdays: ["monday"] }.',
            },
            repeatFrom: {
              type: "string",
              enum: ["DUE_DATE", "COMPLETION_DATE"],
              description:
                "Whether the next occurrence is measured from the due date or the completion date. Defaults to COMPLETION_DATE, which pushes the slot later every time a run is late; scheduled work usually wants DUE_DATE.",
            },
            assigneeId: {
              type: ["string", "null"],
              description:
                "Who owns the task. Takes a user id, an agent identity such as \"ai-agent-claude\", or null to unassign without activating any agent. Assigning to an agent mailbox may activate the hosted runtime unless that mailbox is polling-only.",
            },
            statusRole: {
              type: ["string", "null"],
              description:
                "Board column. \"ready\" is the one get_agent_queue requires: a task is queued for an agent only when it is BOTH assigned to that agent and ready. null moves it back to Inbox. \"waiting\" needs a wait condition: a future dueDateTime or waitOnTaskId (or a blocker already attached); without one the call fails with WAITING_NEEDS_CONDITION. Waiting on a person is not Waiting: move it to Inbox (null) assigned to them.",
            },
            keepAssignee: {
              type: "boolean",
              description:
                "Only with statusRole \"waiting\": keep the assignee. By default a task that enters Waiting is unassigned (waiting is not anyone's work).",
            },
            waitOnTaskId: {
              type: "string",
              description:
                "A task id or identifier this task waits on; attached as a blocker in the same call. With statusRole \"waiting\" it is the wait condition.",
            },
            isAllDay: {
              type: "boolean",
              description: "Treat dueDateTime as a day rather than a moment.",
            },
            reminderTime: {
              type: "string",
              format: "date-time",
              description: "When to remind.",
            },
            reminderType: {
              type: "string",
              enum: ["push", "email", "both"],
              description: "How to remind.",
            },
            isPrivate: {
              type: "boolean",
              description: "Private to you rather than visible to the list.",
            },
          },
          required: ["taskId"],
          // Anything not listed here is an error rather than a silent strip
          // (task ba84653c). See mcp/task-schemas.ts for why.
          additionalProperties: false,
        },
      },
      {
        name: "add_comment",
        description: `Add a comment to a task. Markdown is rendered. ${DECISION_FORMAT_HINT}`,
        inputSchema: {
          type: "object",
          properties: {
            taskId: {
              type: "string",
              description: "Task id (uuid) or identifier such as AWTD-1007",
            },
            content: {
              type: "string",
              description: "Comment content",
            },
            type: {
              type: "string",
              enum: ["TEXT", "MARKDOWN"],
              description: "Comment type",
              default: "TEXT",
            },
            agent: {
              type: "string",
              description:
                "The agent mailbox writing this — \"claude\", \"copilot\", \"codex\", … Pass it when this server has not yet called get_agent_queue in this session, or the write is signed with the OAuth client owner's name instead of the agent's (AWTD-1311). Pass \"me\" to sign as the authenticated user on purpose. A mailbox that cannot be resolved is refused, never silently signed as the caller.",
            },
          },
          required: ["taskId", "content"],
        },
      },
      {
        name: "get_list_messages",
        description:
          "Read the recent messages in a list's chat channel — the thread run summaries are posted into. The loop's only read path into chat: scripts/post-list-message.ts writes and nothing read, so a reply to a summary reached nobody (AWTD-963). Needs the chat:read scope; a connection that predates chat scopes gets 403 until its scope group is adopted in Settings → API Access.",
        inputSchema: {
          type: "object",
          properties: {
            listId: {
              type: "string",
              description:
                "The list whose chat to read. Its channel is resolved (and created if the list has never been chatted in) the same way posting does.",
            },
            limit: {
              type: "number",
              description: "How many of the most recent messages to return. Default 50, max 100.",
            },
            before: {
              type: "string",
              format: "date-time",
              description:
                "Return messages older than this timestamp, for paging back through a thread.",
            },
          },
          required: ["listId"],
        },
      },
      {
        name: "get_task_comments",
        description: "Get all comments for a specific task",
        inputSchema: {
          type: "object",
          properties: {
            taskId: {
              type: "string",
              description: "Task id (uuid) or identifier such as AWTD-1007",
            },
            limit: {
              type: "number",
              description:
                "Return only the newest N comments (oldest first) plus totalCount and, when older ones exist, nextCursor. Omit for the whole history.",
            },
            before: {
              type: "string",
              description: "A nextCursor from a previous page: return the comments older than that comment id.",
            },
            compact: COMPACT_PROPERTY,
          },
          required: ["taskId"],
        },
      },
      ...BLOCKER_TOOLS,
      ...ATTACHMENT_TOOLS,
      ...LIST_TOOLS,
      ...ORCHESTRATION_TOOLS,
      ...PROJECT_GOALS_TOOLS,
      ...GOAL_SIGNALS_TOOLS,
      ...DECISION_EVIDENCE_TOOLS,
      ...MY_TASKS_TOOLS,
      ...PROJECT_MEMBERS_TOOLS,
] as const

const CLAIM_TASK_TOOL = {
  name: 'claim_task',
  description:
    'Atomically claim, resume, release, or heartbeat a task for an agent. The API requires write access to the task. A claim holds the task under a 15-minute lease: send heartbeat every few minutes while working, or the task returns to Ready. Use claim before starting a Ready task, and resume to verify an existing Doing claim after a restart.',
  inputSchema: {
    type: 'object',
    properties: {
      taskId: {
        type: 'string',
        description: 'Task id (uuid) or identifier such as AWTD-1007',
      },
      action: {
        type: 'string',
        enum: ['claim', 'resume', 'release', 'heartbeat'],
        description:
          'claim moves an incomplete Ready task to Doing for this agent; resume confirms its existing Doing claim; release returns its Doing task to Ready; heartbeat renews its claim lease (outcome renewed).',
      },
      agent: {
        type: 'string',
        description:
          'Agent mailbox (claude, copilot, codex, …). With an agent-bound credential it is optional and must match that agent; with client credentials it names the agent to claim for, which the caller must be allowed to assign.',
      },
      worker: {
        type: 'string',
        description:
          'Worker id of this device or slot on the mailbox, e.g. ios-mac/claude-code/1 (1-128 characters of letters, digits and . _ - / :). A claim made with one answers only requests carrying the same one, so a second worker on the same mailbox gets conflict. Send the same value on claim, resume, heartbeat and release.',
      },
    },
    required: ['taskId', 'action'],
    additionalProperties: false,
  },
} as const

/** Every tool, claim_task included: the claim API is on for every board (AWTD-1688). */
export function getOAuthMcpTools() {
  return [...OAUTH_MCP_TOOLS, CLAIM_TASK_TOOL]
}

export { queueRoutingParams } from './queue-routing'
