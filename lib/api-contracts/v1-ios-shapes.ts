/**
 * Canonical iOS-facing response shapes for /api/v1/* endpoints.
 *
 * Why: iOS consumes /api/v1/* directly. Shape drift = silent breakage in
 * production. These interfaces are the contract. Routes should `satisfies`
 * them at the response site so tsc enforces conformance at build time.
 *
 * Scope: only routes the iOS app actively calls. Tasks + comments live in
 * `lib/agent-protocol.ts` (AgentTask / AgentComment) — those predate this
 * file. Everything else lives here.
 *
 * Tests in `tests/api/v1-contract.test.ts` pin the key sets via
 * `as const satisfies ReadonlyArray<keyof T>`. Removing or renaming a key
 * fails the test loudly. Adding a key is fine — but it must also be added
 * to the test's expected-key array, which is the deliberate gate that
 * prevents accidental shape sprawl.
 *
 * That guarantee is only as good as the typecheck behind it, and for a while
 * there was none (AWTD-908). `satisfies` is a COMPILE-TIME assertion, and the
 * root tsconfig.json excludes the whole `tests` tree, so nothing compiled that
 * file: the
 * runtime half only compares the sample object against EXPECTED_KEYS, and both
 * live in the test and drifted together. It stayed green while four keys
 * (statusRole, statusOrder, statusDescription, statusCompleted) were removed
 * from V1List by AWTD-853 and seven more (ownerId, defaultAssignee,
 * aiAgentsEnabled, aiAgentConfig, publicListType, defaultDueTime,
 * showSubtasks) were added to it — drift in both directions, which is exactly
 * what the paragraph above promises to prevent.
 *
 * It is enforced now, by two gates. `tsconfig.contract-tests.json` (the
 * `typecheck:contract-tests` script) covers this pin specifically, and
 * `tsconfig.test-tree.json` (`typecheck:tests`, AWTD-916) covers the WHOLE
 * test tree — every file, no exclusions. Both run in predeploy.
 *
 * So a new type-level pin is compiled the moment you write it, with no
 * exception. AWTD-916 emptied what began as a 193-file exclusion list.
 *
 * Touching any of these shapes implies a coordinated iOS release. Don't
 * silence the tests; bump the iOS minimum version and ship the change in
 * lockstep.
 *
 * Note on `V1Project.customStates` (task 41c90fd3): iOS renders a board's
 * custom columns from it, and decodes it leniently — a missing field reads
 * as "no custom states" rather than as an error. So dropping it would not
 * break a client loudly; every iOS and Mac board would just quietly fall
 * back to the three defaults. If you are narrowing the projects query, that
 * field has to survive the narrowing.
 */

import type { ListSupports } from '@/lib/backends/supports'
import type { ListRemote } from '@/lib/backends/list-wire'
import type { ListDefaultViewValues } from '@/lib/list-default-view'

// ── Shared meta block ─────────────────────────────────────────────────

/**
 * The `meta` block every v1 response carries. iOS uses these for
 * incremental-sync coordination and deprecation telemetry.
 */
export interface V1ResponseMeta {
  apiVersion: 'v1'
  authSource: string
}

export interface V1ListResponseMeta extends V1ResponseMeta {
  total: number
  timestamp: string
  isIncremental: boolean
}

export interface V1ScopedMeta extends V1ResponseMeta {
  total?: number
  taskId?: string
  count?: number
  sortBy?: string
}

// ── Lists ─────────────────────────────────────────────────────────────

/**
 * A single list as returned by /api/v1/lists/[id] and as an element of
 * the array returned by /api/v1/lists. iOS persists this shape locally;
 * a key removal here cascades into a UI/data-layer migration on iOS.
 */
export interface V1List {
  id: string
  ownerId: string
  name: string
  description: string
  color: string
  imageUrl: string | null
  privacy: string
  isFavorite: boolean
  favoriteOrder: number | null
  owner: V1UserSummary | null
  listMembers: V1ListMembership[]
  invitations: V1ListInvitation[]
  taskCount: number
  isVirtual: boolean
  virtualListType: string | null
  sortBy: string | null
  manualSortOrder: unknown
  filterPriority: unknown
  filterAssignee: unknown
  filterDueDate: unknown
  filterCompletion: unknown
  filterRepeating: unknown
  filterAssignedBy: unknown
  filterInLists: unknown
  /**
   * "<ProjectField.id>:<option or iteration id>" — the caller's one
   * project-field filter on a GitHub board, or null (AWTD-1259). Additive:
   * a client that does not decode it loses nothing.
   */
  filterProjectField: string | null
  /**
   * Comma-separated board-column ids the viewer hides in the list view, or null for none
   * (ADEV-397). Per-user, additive: a client that does not decode it loses nothing.
   */
  filterHiddenStatuses: string | null
  /**
   * True when the caller has no view of their own and sees the list's default view; false when
   * their own sort and filters are showing (ADEV-694). Absent when the server did not say, which
   * clients read as "their own view". Additive.
   */
  followsDefaultView?: boolean
  /**
   * The list's default view, whatever the caller's own is: what Clear puts filters back to. Null
   * when the list has no default; absent when the server did not say (ADEV-1711). Additive.
   * Read-only: the key that sets a default is `defaultView`, so a client that sends whole lists
   * back never writes one.
   */
  listDefaultView?: ListDefaultViewValues | null
  defaultPriority: number | null
  defaultRepeating: string | null
  defaultAssigneeId: string | null
  /**
   * The resolved user, not just the id. Legacy /api/lists enriches its raw
   * rows the same way; without it a client holds an id it has no user for and
   * every assignee name and avatar renders blank. (Task dc143ab2)
   */
  defaultAssignee: V1UserSummary | null
  /**
   * Enabled agent types. ALWAYS `string[]` — iOS/Mac decode it as `[String]?`
   * and a dictionary here made every shipped client drop every list. The
   * per-list default agent lives in `aiAgentConfig`, which old clients ignore.
   * Both are built by lib/resolve-default-agent.ts → serializeListAgentFields.
   */
  aiAgentsEnabled: string[]
  aiAgentConfig: { enabledTypes: string[]; defaultAgentId: string | null; allowMemberAssignment?: boolean }
  publicListType: string | null
  defaultIsPrivate: boolean | null
  defaultDueDate: string | null
  // GET and PUT /lists/:id and the live `v1List` emit this (one shape since
  // AWTD-1046); optional because the collection response still omits it.
  defaultDueTime?: string | null
  githubRepositoryId: string | null
  preferredAiProvider: string | null
  // Project status board fields. `null` for lists that don't belong to a
  // project (the common case for legacy lists). When `projectId` is set,
  // iOS treats the list as a project-domain list (listType "regular") or
  // a status-board column (listType "status").
  //
  // Two more flavors reach the wire from GitHub-backed boards: "label"
  // (AWTD-1188) and "milestone" (AWTD-1189). Both are tags a task carries by
  // membership, never destinations — `isTagList` in lib/list-flavors.ts is the
  // test. The union said `regular | status` while labels already shipped, so a
  // cast in lib/lists/v1-list-shape.ts was covering for it.
  //
  // The four `status*` fields that used to sit here are gone (AWTD-853): a
  // board column stopped being a list in AWTD-562, and the rows that carried
  // them were deleted by `20260821000000_drop_status_lists`. `Task.statusRole`
  // is a different field and is still the live one.
  projectId: string | null
  /**
   * The board's own columns (custom ones, and renames of the defaults) as role, name and order.
   * Present only on a list in a project, public or not, from GET and PUT /lists/:id and the live
   * `v1List`, for a reader who is not sent the project itself (ADEV-1334, ADEV-1624). A client that
   * holds the project uses its `customStates` instead.
   */
  boardStates?: Array<{ role: string; name: string; order: number }>
  //
  // A fifth, "iteration" (AWTD-1230): a GitHub project iteration, also a tag.
  listType: 'regular' | 'status' | 'label' | 'milestone' | 'iteration'
  // Per-list "Recently completed" window config. null = legacy 24h default.
  // Shape mirrors lib/recently-completed-window.ts → RecentlyCompletedWindow.
  recentlyCompletedWindow: unknown
  // Show subtasks inline in this list. Always a boolean on the wire — a null
  // column is emitted as `true`, because absent must mean SHOW. Combine with
  // the user's subtaskDisplay per lib/list-subtask-visibility.ts.
  showSubtasks: boolean
  // Agents claim before working this board (AWTD-1688). Always a boolean on the
  // wire; false when not enrolled.
  agentClaimRequired: boolean
  // What this list's backend can do (AWTD-1190, spec §11.2). Optional: a
  // server older than the field omits it, and absent means classic.
  supports?: ListSupports
  // Which backend the list lives in (AWTD-1256, spec §11.2); null is a classic
  // list. Ask `supports` what it can do — this is for what it IS, e.g. so a
  // client never runs a second sync engine against a GitHub-backed list.
  // Optional for the same reason as `supports`: an older server omits it.
  backend?: 'github_project' | null
  // The GitHub Project a GitHub-backed list mirrors (AWTD-1222). Null on a
  // classic list.
  remote?: ListRemote | null
  // An iteration list's dates (AWTD-1230). Null unless listType is
  // "iteration"; optional because an older server omits it. `hidden` is true once the iteration has ended: keep the list
  // and its tasks, reachable by search or link, but leave it out of list-shaped
  // surfaces (Jon's decision (b)). It is derived when served, so a client
  // syncing by `updatedSince` should compare `endsOn` (YYYY-MM-DD, the last
  // day, inclusive) to today rather than wait for the list to change.
  iteration?: { startDate: string; endsOn: string; hidden: boolean } | null
  createdAt: string | Date
  updatedAt: string | Date
}

export interface V1UserSummary {
  id: string
  name: string | null
  email: string
  image: string | null
  isAIAgent: boolean
  aiAgentType: string | null
}

export interface V1ListMembership {
  listId?: string
  userId?: string
  role: string
  user: V1UserSummary
}

export interface V1ListInvitation {
  id: string
  listId: string
  email: string
  role: string
  token?: string
  createdAt: string | Date
  createdBy: string | null
}

export interface V1ListsResponse {
  lists: V1List[]
  meta: V1ListResponseMeta
}

export interface V1ListResponse {
  list: V1List
  meta: V1ResponseMeta
}

// ── Projects (status boards) ──────────────────────────────────────────

/**
 * A single project as returned by /api/v1/projects (collection) and
 * /api/v1/projects/[id] (single). iOS uses this to render the board.
 *
 * `lists` is the project's domain lists (listType "regular") plus the
 * user's per-user global status columns (listType "status",
 * `projectId: null`, shared across every project board). The same V1List
 * shape is used for both so iOS doesn't need a second decoder.
 */
export interface V1Project {
  id: string
  name: string
  description: string | null
  color: string
  imageUrl: string | null
  ownerId: string
  owner: V1UserSummary | null
  members: V1ProjectMember[]
  lists: V1List[]
  /**
   * The board's own custom columns, as stored on `Project.customStates`.
   *
   * `unknown` rather than a parsed `StatusState[]` on purpose: the column is
   * free-form `Json?` and `parseCustomStates` is deliberately lenient about
   * its contents, so a narrower type here would be a promise this side does
   * not keep.
   *
   * It reaches the client because `projectInclude` (lib/projects-service.ts)
   * uses Prisma `include`, which returns every scalar on `Project` —
   * narrowing that to a `select` would drop it without touching a line that
   * names it. `tests/lib/projects-service.test.ts` guards that at runtime;
   * this declaration is what makes the field part of the contract at all.
   */
  customStates?: unknown
  createdAt: string | Date
  updatedAt: string | Date
}

export interface V1ProjectMember {
  projectId?: string
  userId?: string
  role: string
  user: V1UserSummary
}

export interface V1ProjectsResponse {
  projects: V1Project[]
  meta: V1ResponseMeta
}

export interface V1ProjectResponse {
  project: V1Project
  meta: V1ResponseMeta
}

// ── List members ──────────────────────────────────────────────────────

/**
 * Member shape used by /api/v1/lists/[id]/members. Distinct from the
 * V1ListMembership embedded in V1List — this is the dedicated GET shape
 * with role flags pre-derived for iOS.
 */
export interface V1ListMember {
  id: string
  name: string | null
  email: string
  image: string | null
  role: string
  isOwner: boolean
  isAdmin: boolean
  type?: string
}

export interface V1MembersResponse {
  members: V1ListMember[]
  meta: V1ResponseMeta
}

export interface V1MemberMutationResponse {
  message: string
  member: V1ListMember
  meta: V1ResponseMeta
}

// ── Comments ──────────────────────────────────────────────────────────

/**
 * Comment shape returned by both /api/v1/comments/[id] and
 * /api/v1/tasks/[id]/comments. iOS uses the same decoder for both.
 */
export interface V1Comment {
  id: string
  content: string
  type?: string | null
  authorId: string
  author: V1UserSummary | null
  secureFiles?: V1SecureFileSummary[]
  createdAt: string | Date
  updatedAt: string | Date
}

export interface V1SecureFileSummary {
  id: string
  filename: string
  contentType: string | null
  size: number | null
  url?: string
}

export interface V1CommentResponse {
  comment: V1Comment
  meta: V1ResponseMeta
}

export interface V1CommentsResponse {
  comments: V1Comment[]
  meta: V1ScopedMeta
}

// ── Users me settings ─────────────────────────────────────────────────

/**
 * Reminder settings as returned by GET/PUT /api/v1/users/me/settings.
 * iOS's reminder configuration UI binds directly to this shape.
 */
export interface V1ReminderSettings {
  enablePushReminders: boolean
  enableEmailReminders: boolean
  defaultReminderTime: number
  enableDailyDigest: boolean
  dailyDigestTime: string
  dailyDigestTimezone: string
  quietHoursStart: string | null
  quietHoursEnd: string | null
}

export interface V1MeSettingsResponse {
  settings: {
    reminderSettings: V1ReminderSettings
  }
  meta: V1ResponseMeta
}

// ── Public lists ──────────────────────────────────────────────────────

/**
 * Public-list shape returned by /api/v1/public/lists for the discovery
 * feed. Distinct from V1List — strips fields not safe to expose
 * unauthenticated, adds memberCount.
 */
export interface V1PublicList {
  id: string
  name: string
  description: string
  color: string
  privacy: string
  publicListType: string | null
  imageUrl: string | null
  createdAt: string | Date
  updatedAt: string | Date
  owner: V1UserSummary | null
  admins: V1UserSummary[]
  taskCount: number
  memberCount: number
}

export interface V1PublicListsResponse {
  lists: V1PublicList[]
  meta: V1ScopedMeta
}

// ── Shortcodes ────────────────────────────────────────────────────────

/**
 * Shortcode shape returned by /api/v1/shortcodes. iOS uses this for
 * share-sheet generation.
 */
export interface V1Shortcode {
  code: string
  targetType: string
  targetId: string
  url: string
}

export interface V1ShortcodeResponse {
  shortcode: V1Shortcode
  meta: V1ResponseMeta
}

export interface V1ShortcodesResponse {
  shortcodes: V1Shortcode[]
  meta: V1ScopedMeta
}

// ── Users ─────────────────────────────────────────────────────────────

/**
 * Search-result user shape returned by /api/v1/users/search. Differs
 * from V1UserSummary by including the iOS-derived flags
 * `isListMember` and `isCodingAgent` used to drive the quick-pick UI.
 */
export interface V1UserSearchResult {
  id: string
  name: string | null
  email: string
  image: string | null
  isAIAgent?: boolean
  aiAgentType?: string | null
  isListMember?: boolean
  isCodingAgent?: boolean
}

export interface V1UsersSearchResponse {
  users: V1UserSearchResult[]
  listMemberCount: number
  meta: V1ResponseMeta
}

/**
 * Response for /api/v1/users/[userId]/profile — public-profile view
 * with derived stats and recent shared-task list.
 */
export interface V1UserProfileResponse {
  user: {
    id: string
    name: string | null
    email: string
    image: string | null
    createdAt: string | Date
    isAIAgent: boolean
    aiAgentType: string | null
  }
  stats: {
    completed: number
    inspired: number
    supported: number
  }
  sharedTasks: unknown[]
  isOwnProfile: boolean
  meta: V1ResponseMeta
}

// ── Reminders ─────────────────────────────────────────────────────────

/**
 * Embedded task summary in a v1 reminder. Mirrors the legacy
 * LegacyReminderTask shape so iOS's task-summary decoder can be reused.
 */
export interface V1ReminderTask {
  id: string
  title: string
  description: string | null
  dueDateTime: string | Date | null
  priority: number | null
  completed: boolean
  listNames: string[]
}

/**
 * v1 Reminder shape returned by /api/v1/reminders. Same body keys as
 * LegacyReminder; the v1 envelope adds `meta` for consistency with the
 * rest of the v1 surface.
 */
export interface V1Reminder {
  id: string
  type: string
  scheduledFor: string | Date
  retryCount: number
  snoozeCount: number
  task: V1ReminderTask | null
}

export interface V1RemindersResponse {
  reminders: V1Reminder[]
  summary: Record<string, number>
  total: number
  meta: V1ResponseMeta
}

export interface V1ReminderDismissResponse {
  success: true
  dismissedCount: number
  meta: V1ResponseMeta
}

export interface V1ReminderSnoozeResponse {
  success: true
  scheduledFor: string | Date
  snoozeCount: number
  meta: V1ResponseMeta
}

// ── Generic message/delete responses ──────────────────────────────────

export interface V1MessageResponse {
  message: string
  meta: V1ResponseMeta
}

export interface V1DeleteResponse {
  success: true
  message: string
  meta: V1ResponseMeta
}

// ── Auth ──────────────────────────────────────────────────────────────

/**
 * Common user payload returned by Apple/Google sign-in and mobile-session.
 * Mirrors the `user` object from legacy /api/auth/{apple,google,mobile-session}.
 */
export interface V1AuthUser {
  id: string
  email: string | null
  name: string | null
  image: string | null
}

export interface V1AuthSignInResponse {
  user: V1AuthUser
  meta: V1ResponseMeta
}

export interface V1AuthSessionResponse {
  user: V1AuthUser
  meta: V1ResponseMeta
}

// ── Connections (GET/DELETE /api/v1/users/me/connections) ─────────────
//
// Everything that can act as the account, from every source, in one list.
// A client decodes `kind` leniently (an unknown kind is a row it cannot
// revoke, not a decode failure) and treats `detail` as optional.

export type V1ConnectionKind =
  | 'oauthClient'    // an OAuth client the user created (developer console)
  | 'authorizedApp'  // a dynamically registered client approved on the consent page
  | 'customAgent'    // a Custom Agent the user registered (client owned by its bot user)
  | 'accessToken'    // a user-level access token (e.g. the Copilot cloud agent)
  | 'webhook'        // the user's webhook server

/**
 * What a row IS, once the three `OAuthClient`-backed kinds above are seen for
 * what they are: one credential with three owners. Group by this; revoke by
 * `kind` (AWTD-981).
 */
export type V1ConnectionCategory =
  | 'app'      // client id + secret, whoever owns it
  | 'token'    // a bearer string, pasted
  | 'webhook'  // the server we call OUT to, rather than one calling in

/** For an app, whose it is. `null` for a token or a webhook. */
export type V1ConnectionOwner =
  | 'you'         // you made it in the developer console
  | 'thirdParty'  // you approved it on the consent page
  | 'agent'       // it belongs to a Custom Agent you registered

export interface V1ConnectionDetail {
  clientId?: string
  grantTypes?: string[]
  activeTokens?: number
  permissions?: string[]
  /** Access tokens: minted with explicit scopes (AWTD-1567), shown in `scopes`. */
  scoped?: boolean
  /** Access tokens: whether ASTRID_TOKEN_SCOPE_ENFORCEMENT holds this token to its scopes now. */
  scopeEnforced?: boolean
  agentId?: string
  webhookUrl?: string
  description?: string | null
}

export interface V1Connection {
  /** OAuthClient.id, MCPToken.id, the Custom Agent's User.id, or the literal 'webhook'. */
  id: string
  kind: V1ConnectionKind
  /** Which of the three real types this is — the grouping a client renders. */
  category: V1ConnectionCategory
  /** Whose app it is; `null` where the category has no owner to draw. */
  owner: V1ConnectionOwner | null
  name: string
  /** The email this credential authors as: the user, an agent@, or a Custom Agent. */
  actsAs: string | null
  /**
   * OAuth scopes the credential holds; '*' where it grants everything. For a
   * scoped access token these are its own scopes, enforced only when
   * `detail.scopeEnforced` is true (AWTD-1567).
   */
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  status: 'active' | 'expired' | 'disabled'
  revocable: boolean
  /** Which settings page owns further management of this row. */
  manageIn: 'agents' | 'connections'
  detail?: V1ConnectionDetail
}

export interface V1ConnectionsResponse {
  connections: V1Connection[]
  meta: V1ScopedMeta
}

export interface V1ConnectionRevokeResponse {
  success: true
  kind: V1ConnectionKind
  id: string
  revokedTokens?: number
  meta: V1ResponseMeta
}

/**
 * POST /api/v1/users/me/access-tokens — mint a user-level access token
 * (AWTD-1312). `token` is the only time the plaintext is returned by this
 * route; the new row appears in the connections list as kind `accessToken`.
 */
/** POST /api/v1/users/me/access-tokens/:id/rotate — the replacement token, shown once (AWTD-1567). */
export type V1AccessTokenRotateResponse = V1AccessTokenCreateResponse & {
  /** MCPToken.id of the new row; the old one is revoked. */
  id: string
  replacedId: string
  /** When the replaced token stops working (ADEV-439); null when it was revoked now. */
  replacedExpiresAt: string | null
}

export interface V1AccessTokenCreateResponse {
  success: true
  token: string
  permissions: string[]
  /** Explicit scopes the token was minted with (AWTD-1567); null = unscoped ('*'). */
  scopes: string[] | null
  expiresAt: string | null
  description: string | null
  createdAt: string
  meta: V1ResponseMeta
}

/**
 * POST /api/v1/auth/desktop/exchange — a one-time hand-off code plus its PKCE
 * verifier, traded for a session.
 *
 * `sessionToken` is returned in the body, never as a Set-Cookie: the caller is
 * a native app that stores the credential itself.
 *
 * `sessionCookieName` exists because that client holds a whole `Cookie` header
 * and has to choose a name before it has ever seen a server cookie — the
 * `__Secure-` prefix is used in production and not in development. Guessing
 * wrong means signing in successfully and then reading as signed out.
 */
export interface V1DesktopExchangeResponse {
  sessionToken: string
  expiresAt: string
  sessionCookieName: string
  user: V1AuthUser
  meta: V1ResponseMeta
}

// ── Blockers — "waiting on" (AWTD-1002) ───────────────────────────────

/**
 * One blocker as /api/v1/tasks/[id]/blockers renders it.
 *
 * `hidden: true` is the permission case: the reader may not see this task, so
 * it carries an id and nothing else. A hidden blocker STILL BLOCKS — a client
 * must count it, not drop it. The copy says "waiting on"; the wire says
 * "blocker" (docs/specs/TASK_BLOCKING_DEPENDENCIES.md).
 */
export interface V1Blocker {
  id: string
  title?: string
  identifier?: string | null
  completed?: boolean
  hidden?: true
}

/** GET /api/v1/tasks/[id]/blockers */
export interface V1BlockersResponse {
  /** Tasks this one is waiting on. */
  blockedBy: V1Blocker[]
  /** Tasks waiting on this one. */
  blocks: V1Blocker[]
  /**
   * Every visible task that waits on this one, transitively: the tasks it may
   * not be made to wait on, because the write would refuse the cycle (409
   * `dependency_cycle`). A picker drops these rather than offering them.
   */
  dependentIds: string[]
  meta: V1ResponseMeta
}

/**
 * POST /api/v1/tasks/[id]/blockers (201 created, 200 already linked) and
 * DELETE /api/v1/tasks/[id]/blockers/[blockingTaskId].
 */
export interface V1BlockerMutationResponse {
  taskId: string
  blockingTaskId: string
  blockedBy: V1Blocker[]
  meta: V1ResponseMeta
}

/**
 * The id arrays GET /api/v1/tasks/[id] adds beside `listIds`. OPTIONAL on the
 * contract so iOS and web ship independently: a client that has never heard of
 * them is unaffected.
 */
export interface V1TaskBlockerIds {
  blockedBy?: string[]
  blocks?: string[]
}
