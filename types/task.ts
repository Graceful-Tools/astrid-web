export interface User {
  id: string
  name?: string | null
  email: string
  image?: string | null
  createdAt: Date
  defaultDueTime?: string // HH:MM format, defaults to "17:00"
  isPending?: boolean // For users who have been invited but haven't accepted yet
  isAIAgent?: boolean // Whether this user is an AI agent
  aiAgentType?: string | null // Type of AI agent ('coding_agent', etc.)
}

export interface ListMember {
  id: string
  listId: string
  userId: string
  role: string
  createdAt: Date
  updatedAt: Date
  user?: User // Optional to handle cases where user relation isn't included
}

export interface Project {
  id: string
  name: string
  description?: string | null
  color?: string
  imageUrl?: string | null
  ownerId: string
  owner?: User
  lists?: TaskList[]
  createdAt: Date
  updatedAt: Date
}

export interface TaskList {
  id: string
  name: string
  projectId?: string | null
  /**
   * Which backend owns this list's tasks (AWTD-1256, spec §11.2).
   * Absent or null is a classic local list; "github_project" is a board the
   * server mirrors from GitHub, which is what makes project fields apply
   * (AWTD-1210).
   */
  backend?: "github_project" | null
  listType?: "regular" | "status" | null
  color?: string
  imageUrl?: string | null
  coverImageUrl?: string | null
  privacy: "PRIVATE" | "SHARED" | "PUBLIC"
  publicListType?: string | null // 'read_only' or 'collaborative' for PUBLIC lists
  owner: User
  ownerId: string
  admins?: User[] // Can manage list settings and members
  members?: User[] // Can add, edit, and manage tasks on the list
  listMembers?: ListMember[] // New member management structure
  defaultAssignee?: User
  defaultAssigneeId?: string | null
  defaultPriority?: 0 | 1 | 2 | 3
  defaultRepeating?: "never" | "daily" | "weekly" | "monthly" | "yearly" | "custom"
  defaultIsPrivate?: boolean
  defaultDueDate?: "none" | "today" | "tomorrow" | "next_week"
  defaultDueTime?: string | null // HH:MM format, or null for "all day"
  mcpEnabled?: boolean // Whether MCP access is enabled for this list
  mcpAccessLevel?: "READ" | "WRITE" | "BOTH" // MCP access level

  // AI Coding Agent Configuration
  preferredAiProvider?: string | null // 'claude', 'openai'
  fallbackAiProvider?: string | null // backup AI provider
  githubRepositoryId?: string | null // target GitHub repository full name (e.g., 'user/repo')
  aiAgentsEnabled?: string[] | null // enabled agent types — always an array on the v1 wire (iOS/Mac decode it as [String])
  aiAgentConfig?: { enabledTypes: string[]; defaultAgentId: string | null; allowMemberAssignment?: boolean } | null // full config; carries the per-list default agent
  createdAt: Date
  updatedAt: Date
  description?: string
  tasks?: Task[]
  // Incomplete tasks the caller can see. GET /api/v1/public/lists sends this
  // (its _count holds only listMembers), so the sidebar reads it (ADEV-887).
  taskCount?: number
  
  // Favorites system
  isFavorite?: boolean
  favoriteOrder?: number | null
  
  // Virtual list filtering settings
  filterCompletion?: string | null // "completed", "incomplete", "all"
  // Per-list "Recently completed" window. null = legacy 24h default.
  // Shape: see lib/recently-completed-window.ts → RecentlyCompletedWindow.
  recentlyCompletedWindow?: unknown | null
  // Show subtasks inline in this list. Absent/null = show (the default).
  // Combined with the user's subtaskDisplay by lib/list-subtask-visibility.ts.
  showSubtasks?: boolean | null
  // Agents claim before working this board (AWTD-1688). Absent = not enrolled.
  agentClaimRequired?: boolean | null
  filterDueDate?: string | null // "all", "today", "overdue", "this_week", "this_month", "this_calendar_week", "this_calendar_month"
  filterAssignee?: string | null // "current_user", "unassigned", specific user ID, etc.
  filterAssignedBy?: string | null // "current_user", specific user ID, etc.
  filterRepeating?: string | null // "not_repeating", "daily", "weekly", "monthly", "yearly", "custom", "all"
  filterPriority?: string | null // "all", "0", "1", "2", "3" for priority levels
  filterInLists?: string | null // "dont_filter", "not_in_list", "in_list", "list:<id>" (ADEV-701)
  filterProjectField?: string | null // "<fieldId>:<valueId>" on a GitHub board — lib/project-field-filter.ts
  followsDefaultView?: boolean // true: the caller has no view of their own and sees the list's default (ADEV-697)
  listDefaultView?: ListDefaultViewValues | null // the list's default view, null when it has none (ADEV-1711)
  filterHiddenStatuses?: string | null // comma-separated hidden board-column ids — lib/status-filter.ts (ADEV-397)
  isVirtual?: boolean // For virtual lists
  virtualListType?: string | null // "today", "not-in-list", "assigned", "assigned-to-me" for predefined virtual lists
  sortBy?: string | null
  manualSortOrder?: string[] | null
}

export interface ListPermission {
  userId: string
  listId: string
  role: "owner" | "admin" | "member" | "viewer"
}

export interface Comment {
  id: string
  content: string
  type: "TEXT" | "MARKDOWN" | "ATTACHMENT"
  author: User | null
  authorId: string | null
  /** A GitHub comment's author with no Astrid identity (AWTD-1283); shown as "@login". */
  remoteAuthorLogin?: string | null
  taskId: string
  createdAt: Date
  updatedAt: Date
  attachmentUrl?: string
  attachmentName?: string
  attachmentType?: string
  attachmentSize?: number
  parentCommentId?: string
  replies?: Comment[]
  secureFiles?: SecureFile[]
}

export interface Attachment {
  id: string
  name: string
  url: string
  type: string
  size: number
  createdAt: Date
  taskId: string
}

export interface SecureFile {
  id: string
  blobUrl: string
  originalName: string
  mimeType: string
  fileSize: number
  uploadedBy: string
  taskId?: string | null
  listId?: string | null
  commentId?: string | null
  /**
   * What the file was uploaded for: "message" (a comment or chat composer) |
   * "task" (the task form) | null on rows predating the field (task ded31696).
   */
  attachTarget?: string | null
  createdAt: Date
  updatedAt: Date
}

import type { CustomRepeatingPattern } from "./repeating"
import type { ListDefaultViewValues } from "@/lib/list-default-view"

export type RepeatFromMode = "DUE_DATE" | "COMPLETION_DATE"

/** A task's trade-off label, why, and where it sorts (ADEV-281). */
export interface TaskEstimateSummary {
  /** `do-now` | `experiment-first` | `needs-review` | `dont` (astrid-core `tradeoff::Label`). */
  label: string
  /** A code and the values behind it; the client words it. */
  labelReasons?: { code: string; [key: string]: unknown }[]
  /** Compared lexicographically, smaller first. */
  sortKey: number[]
}

/** `Task.assignedBy`: no email, by contract (lib/tasks/task-assigned-by.ts). */
export interface TaskAssignedBy {
  id: string
  name: string | null
  image: string | null
  isAIAgent: boolean
}

export interface Task {
  id: string
  title: string
  description: string
  assignee?: User | null
  assigneeId?: string | null
  /** Every assignee, primary first; `assigneeId` is `assigneeIds[0]` (AWTD-1190, lib/task-assignees.ts). */
  assigneeIds?: string[]
  creator: User
  creatorId: string
  /**
   * Who gave the task its current assignee, and when (ADEV-393): the server's TaskEvent trail.
   * On `GET /api/v1/tasks/:id`, the PUT response, task events and `?include=assignedBy`. Null when the
   * trail does not say; absent when nobody asked (hooks/task-manager/fill-assigners.ts).
   */
  assignedBy?: TaskAssignedBy | null
  assignedAt?: Date | string | null
  /** The agent's claim lease and its last heartbeat (AWTD-1688); drives the Doing card's liveness ring (ADEV-506). */
  claimHeartbeatAt?: Date | string | null
  claimLeaseExpiresAt?: Date | string | null
  when?: Date // Legacy due date field - kept for backward compatibility
  dueDate?: Date | null // Legacy field - kept for backward compatibility
  dueDateTime?: Date | null // New field with full datetime support
  isAllDay?: boolean // Whether this is an all-day task (true = all-day, false = timed)
  reminderTime?: Date | null // When to send reminder notification
  reminderSent?: boolean // Track if reminder was sent
  reminderType?: "push" | "email" | "both" | null // Type of reminder to send
  repeating: "never" | "daily" | "weekly" | "monthly" | "yearly" | "custom"
  repeatingData?: CustomRepeatingPattern
  repeatFrom: RepeatFromMode // How to calculate next occurrence: from due date or completion date
  occurrenceCount: number // Number of times this repeating task has been completed
  timerDuration?: number | null // Duration in minutes for the task timer
  lastTimerValue?: string | null // Last completion details for the timer
  priority: 0 | 1 | 2 | 3
  lists: TaskList[]
  isPrivate: boolean
  completed: boolean
  /**
   * When the task was completed. Backdatable by sync, so it is the real stamp;
   * readers fall back to updatedAt when absent (lib/recently-completed-window.ts
   * set the convention). Null/undefined while the task is open.
   */
  completedAt?: Date | string | null
  /**
   * Why the task was closed, when it was not simply done (task 11042ae3):
   * "canceled" | "duplicate" | "not_planned". Null/undefined means completed
   * normally, or still open — so it renders nothing until someone uses it.
   */
  closedReason?: string | null
  /**
   * A GitHub project's field VALUES, keyed by `ProjectField.id` (AWTD-1208,
   * spec §9.4.3). No names and no types — those come once per project from
   * `GET /api/v1/projects/:id/fields` — and **no key at all** on a task with
   * no values, so every task outside a GitHub board is unchanged.
   *
   * List responses carry it only with `?include=fields`; the detail route
   * always does.
   */
  fields?: Record<string, string | number> | null
  /**
   * The label and sort key the task's latest estimate earned under the project's trade-off policy
   * (ADEV-281). **No key at all** where no policy is stated. List responses carry it only with
   * `?include=estimate` (lib/tasks/v1-task-estimate.ts); the policy sort compares `sortKey` and never
   * evaluates it.
   */
  estimate?: TaskEstimateSummary | null
  /**
   * Board status as a state on the task (AWTD-562): ready | doing | waiting |
   * a project's custom role. Null/undefined means Inbox; Done is derived from
   * `completed`. Replaces membership in a status list.
   */
  statusRole?: string | null
  /**
   * Why the server put this task in front of a person, and when
   * (docs/specs/STUCK_TASK_ESCALATION.md): agent_stalled | agent_wake_capped. Read them through
   * `taskAttention` (lib/task-attention.ts), which answers only for an open Inbox card.
   */
  attentionReason?: string | null
  attentionAt?: Date | string | null
  /**
   * Who is working this open Doing task (ADEV-676/733). Drawn through core's row
   * (lib/core-rules/working-core.ts), never from these fields in TypeScript.
   */
  working?: {
    agentName?: string | null
    device?: string | null
    session?: string | null
    sessionUrl?: string | null
    since: string
    live: boolean
    heartbeatAt?: string | null
    commentId?: string | null
  } | null
  /**
   * Human-readable id, e.g. "AWTD-142" (AWTD-1016). Minted while the task is
   * on a project list and kept after it leaves. Whether it DISPLAYS is
   * `shouldShowTaskIdentifier` in lib/task-identifier-links.ts, never ad hoc.
   */
  identifier?: string | null
  /**
   * The occurrence this one replaced, in SPAWN mode (AWTD-1219, spec §10.2).
   * Null on every task outside a GitHub board — which is almost all of them —
   * because a classic list rolls the same row forward instead of spawning a
   * successor.
   */
  previousOccurrenceId?: string | null
  /**
   * The occurrence that replaced this one: whichever task points back at it.
   *
   * Carried by the DETAIL payload only. Absent on a task that came from a list
   * response, which is why a reader must treat absent and null alike rather
   * than concluding there is no successor.
   */
  nextOccurrenceId?: string | null
  /** Legacy attachment rows. Only the MCP handlers write these. */
  attachments: Attachment[]
  /**
   * Secure files hung on the task. Includes the ones its comments carry (they
   * are uploaded with a `{ taskId }` context), so read this through
   * lib/task-attachments rather than directly — task-level means
   * `commentId === null` (task b4a362f1).
   */
  secureFiles?: SecureFile[]
  comments: Comment[]
  createdAt: Date
  updatedAt: Date
  originalTaskId?: string
  parentTaskId?: string | null // Subtasks: parent task id (nil = top-level)
  subtaskDepth?: number // Client-only: nesting depth annotated by the list splice
  sourceListId?: string // Which public list this was copied from
}

export type RepeatOption = {
  value: Task["repeating"]
  /** i18n key naming the resulting state, not a literal (task ab01186a). */
  labelKey: string
}

export type PriorityLevel = {
  value: Task["priority"]
  label: string
  color: string
}
