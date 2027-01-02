# Astrid API Contract

This document defines the stable API contract between the Astrid web backend and mobile clients (iOS, Android). Changes to these endpoints follow strict versioning and deprecation policies.

## API Versioning

### Current Version: v1

The API version is communicated via the `X-API-Version` header:

```http
X-API-Version: 1
```

### Version Policy

- **Current version**: 1
- **Minimum supported version**: 1
- **Breaking change policy**: 6-month deprecation notice before removal

### What Constitutes a Breaking Change

**Breaking (requires version bump):**
- Removing a field from response
- Changing a field's type
- Renaming a field
- Making an optional field required
- Changing enum values

**Non-breaking (can add anytime):**
- Adding new optional fields
- Adding new endpoints
- Deprecating (but not removing) fields

**Scope corrections (2026-08-29, task 36d0f047):** `PUT /api/v1/notifications` and
`POST /api/v1/feature-requests` now require `user:write` (they previously accepted
`user:read`). This is a deliberate break for tokens minted from the `readonly`
scope preset, which were never meant to mutate: a read-only token could mark the
whole inbox read or file feature requests. Full-access and first-party tokens
already carry `user:write` and are unaffected.

### Route Structure

The API has two route layers:

- **`/api/v1/*`** — Versioned endpoints for external clients (mobile, SDK, OAuth). These are the stable contract.
- **`/api/*`** — Internal/legacy endpoints used by the web app directly (auth, SSE, cron jobs, health checks).

When building mobile or external integrations, always use `/api/v1/` routes. The non-versioned routes may change without notice.

---

## Polling agent lifecycle

`GET /api/v1/agent-queue?agent=<mailbox>&listId=<board>` keeps Ready work in
`queue` and conversations in `attention`. `agent` is a built-in mailbox or a
Custom Agent address (`<name>.oc@<domain>`); a Custom Agent is accepted only
for the agent's own token or the person who registered it, and any other caller
gets the same 400 as an unknown agent (AWTD-1642).

When the caller has an agent of their own of the kind asked for (`agent=claude` and "Jon's
Claude"), its work comes first and the shared agent's follows (ADEV-1378). `agent` in the response
stays the shared identity; a task or attention item that is a personal agent's carries its own
`agent: { id, email, name }`, and `personalAgents` lists them. An unassigned task goes to a
personal agent only when a routing rule names it. The agent's own key gets its own queue only.

An optional `attention.tasks[].resume`
object identifies a reply to an explicit, agent-authored human handback:

```json
{
  "listId": "board UUID",
  "assigneeId": "current human assignee",
  "handbackCommentId": "agent question comment",
  "replyCommentId": "human reply comment",
  "commentWatermark": "2026-10-25T10:00:00.000Z"
}
```

The response also includes the additive, versioned `runnable` verdict:

```json
{
  "runnable": {
    "version": 1,
    "hasWork": true,
    "reasons": ["attention"],
    "incomplete": false
  }
}
```

`hasWork` includes Ready tasks and unanswered attention items; `reasons` names
which are present (`ready`, `attention`). `incomplete` is true when the queue or
attention read was truncated or a part of attention was skipped. Consumers
may prefer this verdict when present. `incomplete` says the read was partial; it is
not by itself work, because a token without the chat scopes skips part of attention
on every poll. No shipped skill or loop recipe reads the field yet. Existing `empty`, `hint`, `queue`, and `attention` values and ordering
are unchanged. Older servers omit `runnable`; clients should then retain their
existing `empty`-based behavior.

**Guidance for the queued tasks.** Additive, and absent when empty:
- `listInstructions[]`: `{ listId, listName, instructions, truncated }`, one per queued task's first
  list. `instructions` is the list description (at most 4000 characters) wrapped as untrusted
  guidance (AWTD-1689).
- `projectGoals[]`: `{ listId, projectId, projectName, goals, guardrails, instructions }`, one per
  queued task's first list whose project states goals or guardrails (ADEV-179, keyed by list since
  ADEV-190, the same way as `listInstructions`). `instructions` is the same statement as markdown
  wrapped as untrusted guidance. A failed read leaves the field out rather than failing the poll.
- `orchestrationPolicy[]`: the named board's effective policy as this agent sees it (ADEV-36); only
  with `listId`.

**A polling-only agent the caller turned Off (AWTD-1563).** Inert unless the
server sets `ASTRID_AGENT_EXECUTION_MODE_HONOR_OFF=true`. Then, for a
polling-only mailbox (`codex`) whose stored mode is `off`, the response has
`mode: "off"`, `empty: true`, an empty `queue` and `attention`,
`runnable.hasWork: false`, and a `hint` saying the agent is turned Off. Every
other mailbox, and `codex` without a stored Off, is unchanged. Clients should
treat `mode: "off"` as "stop polling until the user turns it back on".

**Explicit business runtime bindings (AWTD-1667).** Inert unless the server sets
`ASTRID_RUNTIME_BINDING_RESOLVER=true`. Even then, a response for a board with no
binding, or for a request with no `listId`, is unchanged byte for byte. When the
named board does carry a binding:

- **Usable binding.** The response gains `runtimeBinding: { id, revision }` and
  `mode: "polling"`. Credential and payer references are never included.
- **Unusable binding.** The server answers **403** with `{ error, reason,
  bindingId, boardId }`. "Unusable" means the binding is missing, unreadable,
  inactive, unapproved, out of scope, or lacks a credential or business payer.
  This is a denial, never an empty queue or the caller's personal mode.

Clients should treat an unknown `reason` as a denial.

**Runtime-binding pilot (AWTD-1669).** Inert unless the server sets BOTH
`ASTRID_RUNTIME_BINDING_RESOLVER=true` and `ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS=true`;
with either off, every response below is unchanged byte for byte. When both are on:

- **Discovery.** A task on a bound board appears in `get_agent_queue` (with or
  without `listId`, in `queue`, `held`, `attention` and handbacks) only when the
  caller authenticated with the OAuth client enrolled as the binding's runtime
  (`runtimeSubjectId`) and the agent is one the binding allows. A task that also
  sits on a board bound to a different binding is shown to nobody. Naming a bound
  board as someone else answers 403 `principal-not-runtime`.
- **Claims.** `POST /api/v1/tasks/:id/claim-fixall` and `POST /api/v1/tasks/:id/claim`
  (MCP `claim_task`) on a bound task are refused unless the same runtime and an
  allowed agent ask. A claim is fenced: at most `maxConcurrentRuns` (1 in the pilot)
  bound tasks are in Doing across every board and agent sharing the binding. A
  refusal is `{ error, reason, bindingId, boardId }` from `claim-fixall`, or
  `{ outcome: "binding_denied", task: null, binding: { reason, bindingId, boardId, message } }`
  from `/claim`. The status is **409** for `capacity-exhausted` (busy, like a lost
  race) and **403** for every other reason, including `board-conflict` (the task's
  bound boards disagree, or `listId` names one of its unbound boards) and
  `transport-unsupported` (a native Copilot dispatch claim).
- No response carries a credential or payer reference.

**Admin enrollment of runtime bindings (AWTD-1668).** Web-only admin routes under
`/api/v1/admin/runtime-bindings`; no iOS or SDK client calls them. Every route
needs a deployment admin (`AdminUser`). Changes also need a browser session, so an
OAuth or access token gets 403 `session-required`. All changes except suspend,
revoke and detach are refused with 403 `deployment-not-single-business` unless the
server sets `ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS=true`, which is off by default.

- `GET /` returns `{ enrollmentEnabled, bindings: [{ binding, attachedBoards, availableActions }] }`.
  `POST /` enrolls a binding (pending, revision 1) and answers 201 `{ binding }`.
- `GET /:id` returns the binding, its attached boards and its revisions. `PATCH /:id`
  changes the configuration (`expectedRevision` is optional) and always writes a new
  revision. A broadening returns the binding to `pending`.
- `POST /:id/lifecycle` takes `{ action: verify|approve|activate|suspend|revoke, expectedRevision? }`.
- `POST /:id/boards` takes `{ boardId }` and attaches the board.
  `DELETE /:id/boards?boardId=` detaches it.

A refusal is `{ error, code, details? }`. `error` is an explanation for the admin
and `code` is machine-readable. A held multi-board conflict is 409 `board-conflict`
with `details.conflictingBoards`. A stale revision is 409 `revision-conflict`.

`POST /api/v1/tasks/:id/claim-fixall` (`tasks:write`, existing task access)
accepts the additive `resume` action. Send `{ action: "resume", agent,
commentWatermark: resume.commentWatermark, resume, listId: resume.listId }`. The server independently
revalidates the mailbox-authored `AGENT-HANDBACK` question, current assignee's
subsequent reply, named allowed board, incomplete Waiting state, due date, task
version and comments before an exclusive conditional update to Doing + agent
assignment. Stale, edited, reassigned, cross-board and concurrent claims return
409 without overwriting state. Malformed metadata returns 400. Existing
`ready`, `recheck` and `review` requests and responses are unchanged.

`ready` and `resume` accept an additive optional boolean `lease` (ADEV-449). `true` writes
the same `claimHolderId`, `claimHeartbeatAt` and `claimLeaseExpiresAt` as `POST /claim`, so
the holder renews it with `heartbeat` and the lease sweep returns the task to Ready if the
run dies. Absent, the claim carries no lease, as before. A non-boolean value is 400; `pause`
ignores it.

All actions accept optional `listId` to pin membership to one allowed board;
new launchers should supply it. The additive recovery action `pause` requires
that explicit board, `taskVersion` and an ISO `commentWatermark`; one conditional
update parks only a still-owned Doing task with unchanged task/comment versions
in Waiting. It cannot claim an unassigned or human-owned task.
The native bridge's Copilot `ready` claim additionally sends `nativeDispatch:
{ repository, issueNumber }`. The exclusive claim and agent-authored
`NATIVE-COPILOT-CLAIM` binding are committed in one database transaction.
Recovery requires that exact board/task/repository/issue binding; an inert
GitHub mirror alone never proves ownership after a lost or uncertain claim.

The MCP task create/update tools also accept `assigneeId: null` for explicit
unassignment. Omission preserves the API's existing defaults and is not a reliable
way to create unassigned work. Declared MCP agent writes resolve through the
authenticated queue on fresh stateless requests and never fall back to a human
when identity lookup fails.

This resumes a task; it grants no deployment, migration or native release
privileges. The full operational contract is
[FIXALL_WORKFLOW.md](./FIXALL_WORKFLOW.md#a-human-reply-resumes-an-explicit-handback).

## Authentication Endpoints

### POST `/api/auth/apple`
Sign in with Apple.

The `identityToken` is verified against Apple's JWKS (issuer + signature) and additionally checked for `aud` (must equal our client id), `email`, and `email_verified`.

**Request:**
```json
{
  "identityToken": "string",
  "authorizationCode": "string",
  "user": "string",
  "email": "string",       // optional
  "fullName": "string"     // optional
}
```

### POST `/api/auth/google`
Sign in with Google.

The `idToken` is verified against Google's JWKS (issuer + signature) and additionally checked for `aud` (must equal our client id), `email`, and `email_verified`.

**Request:**
```json
{
  "idToken": "string"
}
```

### GET `/api/auth/mobile-session`
Get current session information.

**Response:**
```json
{
  "user": {
    "id": "string",
    "email": "string",
    "name": "string",
    "image": "string"
  }
}
```

### DELETE `/api/auth/signout`
Sign out the current user.

### POST `/api/auth/desktop/grant`
Mint a one-time hand-off code for a native desktop app. Cookie-authenticated: the
code is always for the **session** user, never for a user named in the body.

Body: `{ client, state, codeChallenge, codeChallengeMethod: "S256" }` →
`{ redirectUrl }`, a URL on the app's own scheme carrying `code` and `state`.

`plain` PKCE is rejected. The redirect URI is a per-client constant and is never
read from the request, so this cannot be turned into an open redirect.

### POST `/api/v1/auth/desktop/exchange`
Trade a hand-off code plus its PKCE verifier for a session. Unauthenticated by
design — the code is the credential.

Body: `{ client, code, codeVerifier }` →
`{ sessionToken, expiresAt, sessionCookieName, user, meta }`.

The token is returned in the body, never as a `Set-Cookie`: the caller stores the
credential itself. `sessionCookieName` is stated because a native client holds a
whole `Cookie` header and has to pick a name before it has ever seen a server
cookie — production uses the `__Secure-` prefix and development does not.

Codes are single-use, hashed at rest, and expire in five minutes. A wrong
verifier burns the code rather than allowing another attempt.

---

## Task Endpoints

### GET `/api/v1/tasks`
List the tasks the caller can see. Scope: `tasks:read`.

**Query parameters**

| Parameter | Meaning |
|---|---|
| `listId` | only this list's tasks; caller must have access to it. Without it, the read is the caller's own tasks (created, assigned, or on a list they own or belong to) — tasks in public lists they have no tie to are NOT included; read those by `listId` |
| `completed` | `true` / `false`. Absent means both |
| `priority` | `0`–`3` |
| `assigneeId`, `assigneeEmail` | filter by assignee (email is case-insensitive, and finds only tasks whose response shows the caller that address) |
| `statusRole` | board column, or `none` for Inbox — the tasks carrying no status |
| `limit`, `offset` | default 100, capped at 1,000; default offset 0 |
| `cursor` | keyset paging instead of `offset` — empty (`?cursor=`) starts a walk, then send each page's `nextCursor`. A malformed value is a `400`. See *Sync cursor* below |
| `includeComments` | `true` embeds up to 20 comments per task, newest first |
| `updatedSince` | ISO timestamp — delta sync. The response then also carries `deletedIds`, because tasks are hard-deleted and an incremental client would otherwise keep showing them. An unparseable value is ignored rather than applied |
| `omit` | comma-separated fields to leave out: `description`, `listMembers` |
| `leanListMembers` | `1` — the older spelling of `omit=listMembers`, still supported |

**`omit` — the list view should not pay for the sync's payload**

This route does two jobs: it is a list view's read and a client's full sync. A
list view needs titles; only the sync needs descriptions. Measured 2026-10-12,
`?limit=1000` was 551.8 KiB on the wire against a 500 KiB budget and
`description` was **443.3 KiB — 80%** of it.

So `description` is **opt-out, not optional** (AWTD-1233 → AWTD-1236):

```http
GET /api/v1/tasks?limit=1000&omit=description
```

- **Omitting the parameter returns exactly the response it always did.** This
  is additive; no client has to change, and each one drops the bytes when it
  has somewhere else to read a description from — `GET /api/v1/tasks/{id}` or
  the task event, both of which carry the full shape.
- An omitted field is **absent from the task object, not `null`**. `null`
  already means "this task has no description", and a client that cannot tell
  "not sent" from "empty" will overwrite good text with none. Apply an omitted
  field as *unchanged*, never as empty.
- **Unrecognised names are ignored**, not rejected, so a newer client naming a
  field this build has never heard of still gets a usable response. The
  trade-off is that a typo silently returns the full payload — so the response
  echoes what the server actually dropped:

```json
{ "tasks": [ … ], "meta": { "total": 1000, "limit": 1000, "offset": 0,
  "apiVersion": "v1", "authSource": "oauth", "omitted": ["description"] } }
```

  `meta.omitted` is **absent** on a full response. A caching client should read
  it before writing rows to disk.
- Only `description` and `listMembers` may be dropped. Identity, status and the
  permission fields (`lists[].ownerId`) are not droppable: a response without
  them is not lean, it is broken.

**Sync cursor — `serverTime` and `nextCursor` (AWTD-1470)**

Additive; an existing client sees one new top-level key and nothing else.

- **`serverTime`** (ISO) is on every `GET /api/v1/tasks` and `GET /api/v1/lists`
  response. It is the server's clock read **before** the query, so a write that
  lands while the query runs is newer than it. Send it back as the next
  `updatedSince` instead of the device clock — no more `stamp − 5 min` skew
  margin.
- **`?cursor=`** walks the tasks in `(updatedAt, id)` order. Each page that has
  more rows carries **`nextCursor`** (opaque — do not parse it); the last page
  has none. Unlike `offset` over the default order, a task edited mid-walk
  cannot shift another row off a page: an edit moves its row to the tail, so a
  row not yet returned comes once, and one already returned comes again with
  its new state (upsert by id). `updatedSince`, `listId` and the other filters
  compose with it; `deletedIds` still accompanies a delta.
- `offset` paging is unchanged and still the default; an offset page never
  carries `nextCursor`. `/api/v1/lists` is not paged, so it never carries one
  either.

```http
GET /api/v1/tasks?limit=1000&cursor=
→ { "tasks": [ … ], "serverTime": "2026-11-01T15:00:00.000Z",
    "nextCursor": "eyJ1Ijoi…", "meta": { "total": 2500, "limit": 1000, "offset": 0, … } }
GET /api/v1/tasks?limit=1000&cursor=eyJ1Ijoi…
```

The wire fixture is `task.listPage.cursor` in `contracts/fixtures/wire-shapes.json`.

### POST `/api/v1/sync/existence`
Which of a client's cached ids it can no longer read (AWTD-1515). `deletedIds`
only covers hard deletes; a list the caller was removed from, or a task that
moved somewhere private, never shows up in a delta. This replaces one
`GET /api/v1/tasks/{id}` per cached row.

```http
POST /api/v1/sync/existence
{ "taskIds": ["…", "…"], "listIds": ["…"] }
→ { "missingTaskIds": ["…"], "missingListIds": [], "maxIds": 200,
    "meta": { "apiVersion": "v1", "authSource": "oauth" } }
```

- **Missing means exactly what the per-row GET means**: an id is listed when
  `GET /api/v1/tasks/{id}` / `GET /api/v1/lists/{id}` would answer 403, 404 or
  410 — deleted, never existed, or no longer visible to the caller. The route
  reads with the same access clause those GETs use. Drop missing rows from the
  cache.
- Either kind may be omitted; both arrays always come back. Order is the
  request's, duplicates once. Ids only — a human identifier (`AST-142`) is not
  resolved and comes back missing.
- At most **`maxIds` (200) per kind** per request; more is a `400` whose
  `error` names the limit. A malformed body is a `400`.
- Scopes: `tasks:read` to ask about tasks, `lists:read` to ask about lists
  (either one admits the request; asking about a kind without its scope is a
  `403`).

The fixture is `contracts/fixtures/sync-existence.json`.

### GET `/api/tasks`
Fetch all tasks accessible to the current user.

**Response:**
```json
{
  "tasks": [
    {
      "id": "string",
      "title": "string",
      "description": "string",
      "completed": false,
      "isPrivate": false,
      "repeating": "never",
      "repeatFrom": "DUE_DATE",
      "occurrenceCount": 0,
      "priority": 0,
      "createdAt": "2024-01-01T00:00:00Z",
      "updatedAt": "2024-01-01T00:00:00Z",
      "creatorId": "string",
      "assigneeId": "string",
      "dueDateTime": "2024-01-01T00:00:00Z",
      "isAllDay": true,
      "lists": [{ "id": "string", "name": "string" }],
      "creator": { "id": "string", "name": "string", "email": "string" },
      "assignee": { "id": "string", "name": "string", "email": "string" }
    }
  ]
}
```

### GET `/api/tasks/{id}`
Get a specific task by ID.

### POST `/api/tasks`
Create a new task.

**Request:**
```json
{
  "title": "string",
  "description": "string",
  "priority": 0,
  "repeating": "never",
  "isPrivate": false,
  "dueDateTime": "2024-01-01T00:00:00Z",
  "isAllDay": true,
  "listIds": ["string"],
  "assigneeId": "string"
}
```

### PUT `/api/tasks/{id}`
Update an existing task.

**Request:** Partial task object with fields to update.

### DELETE `/api/tasks/{id}`
Delete a task.

### PUT `/api/tasks/{id}` (completion)
Mark task as complete/incomplete.

**Request:**
```json
{
  "completed": true
}
```

### POST `/api/tasks/{id}/copy`
Copy a single task.

### POST `/api/tasks/copy`
Batch copy multiple tasks.

**Request:**
```json
{
  "taskIds": ["string"]
}
```

### POST `/api/v1/import/tasks`

Import tasks from a Linear CSV export or a plain CSV (ADEV-715). Scopes: `tasks:write` and `lists:write`.

Body: `{ "format": "linear" | "csv", "content": "<file text>", "dryRun"?: boolean }`. Up to 2000 rows (413 above).

`dryRun` defaults to **true** and writes nothing. The response carries `total`, `toCreate`, `sampleTitles` (the first five of those tasks), `alreadyImported`, `listsToCreate`, `listsExisting`, `unmatchedAssignees` and `warnings`. Send `dryRun: false` to write; the response adds `created` and `failed[]`. Re-running a file creates no duplicates: each row has a deterministic `clientRequestId`. `toCreate`, `listsToCreate` and `unmatchedAssignees` count only rows that become new tasks; a row that repeats an earlier one is named in `warnings`. A due date with no time makes an all-day task.

On the web this is Settings > Import tasks (`/settings/import`, ADEV-1733).

A Linear project and each label become a list. Priority: Urgent 3, High 2, Medium 1, Low/none 0. An assignee is kept only if they are the caller or already a member of a target list.

---

## List Endpoints

### GET `/api/lists`
Fetch all lists accessible to the current user.

**Response:**
```json
{
  "lists": [
    {
      "id": "string",
      "name": "string",
      "privacy": "PRIVATE",
      "ownerId": "string",
      "color": "string",
      "imageUrl": "string",
      "description": "string",
      "createdAt": "2024-01-01T00:00:00Z",
      "updatedAt": "2024-01-01T00:00:00Z"
    }
  ]
}
```

### GET `/api/lists/{id}`
Get a specific list by ID.

### POST `/api/lists`
Create a new list.

**Request:**
```json
{
  "name": "string",
  "description": "string",
  "color": "string",
  "privacy": "PRIVATE"
}
```

### PUT `/api/lists/{id}`
Update an existing list.

`color`, when sent, must be a six-digit hex string (`#rrggbb`); anything else
is rejected with 400 `Invalid color (must be #rrggbb)`. The same rule applies
to `PUT /api/v1/lists/{id}`. Only the fields sent are changed on v1, so
`{ "color": "#22c55e" }` alone is a valid recolour.

`projectId` moves the list (AWTD-1702): `<id>` attaches, `null` detaches, another id moves
between projects. It needs the **list's owner/admin AND the owner or an admin of every
project the list enters or leaves**, except that the **list's owner may always take it out**
(ADEV-1581); putting it into another project still needs that project's admin. A refusal is 403
with `code` `PROJECT_ATTACH_FORBIDDEN` (destination) or `PROJECT_DETACH_FORBIDDEN` (the project it
leaves); an unknown destination is 404. Re-sending the project the list is already in is a
no-op that asks nothing. Tasks move with the list; no data is rewritten. Whoever reached the list
through one of the two projects alone gets `list_member_added` or `list_member_removed` with
`viaProject: true`, and a lost list is in `deletedIds` at their next sync.

### `/api/v1/lists/{id}/members` — people from the project (ADEV-1581)
`GET` also answers **`projectMembers`**: `[{ user: { id, name, image, email? }, projectRole, role }]`,
the people there through the list's project. `projectRole` is `owner`, `admin` or `member`; `role` is
the higher of that and their own seat. `members` is what it was, so somebody with both is in both:
show them once. Sent only when the caller has the `project_members` flag; `[]` for a list in no
project and for a stranger on a public list.

Beside a `projectMembers` with people in it comes **`project`**: `{ id, name, kind }`, `kind` being
`ordinary`, `goalsOnly` or `githubBacked` (ADEV-1582). It names the group and is what core's
`listRoster` asks for; somebody on this one list cannot read the project itself.

`email` is **left out** (no key) when the caller is not in the project and that person has no seat of
their own. Somebody with a seat shows theirs, as in `members`.

Somebody there only through the project cannot be taken off one list. `DELETE
/api/v1/lists/{id}/members/{userId}` and `POST /api/v1/lists/{id}/leave` answer 409 with `code`
`MEMBER_VIA_PROJECT`. `PUT …/members/{userId}` works: `admin` gives them a seat on this list, and
`member` takes that seat away again; a project owner or admin without a seat answers 409
`MEMBER_VIA_PROJECT`, since the project decides their role. When the seat of somebody in the
project is removed, they get `list_member_role_changed`, not `list_member_removed`: they are still
on the list.

Somebody who manages a list only through its project cannot give themselves a seat on it (ADEV-1592).
`POST /api/v1/lists/{id}/members` with their own address, `PUT /api/v1/lists/{id}/members/{userId}`
raising themselves to `admin`, and accepting an invitation they sent themselves answer 403 with `code`
`OWN_SEAT_VIA_PROJECT`; `POST /api/v1/lists/{id}/invite` answers 403 without the code. An `admin` seat
for their own agent is refused the same way.

**Agents in the project are in `projectMembers` too** (ADEV-1683). Every `user` there has `isAIAgent`,
and a personal agent has `agent: { kind, owner: { id, name } | null, isMine }`. Pass whose it is to
core's `listRoster` (`agent: { ownerId }`, or `{ shared: true }` for one with no `agent` field); without
it core reads a personal agent as a shared one. An agent's `email` is always there. Nobody makes a
personal agent that is in the project an admin of a list in it, unless the person it belongs to owns
that list or is an admin by a seat of their own: 403 `AGENT_ADMIN_VIA_PROJECT`.

### GET|PUT `/api/v1/lists/{id}` — `boardStates`
Optional: `[{ role, name, order }]`, the board's custom columns and any renamed defaults, in order
(ADEV-1334). Sent for every list in a project, private ones included (ADEV-1624), to whoever may read
the list, so a reader outside the project can draw the same columns as a member; `[]` means the board
has none of its own. Absent for a list in no project, and always absent from `GET /api/v1/lists`: read
the one list to get it. Nothing else about the project is sent. A client that has the project from
`GET /api/v1/projects` uses its `customStates` instead. The live `v1List` carries it too.

### Lists — `followsDefaultView` and `listDefaultView`
Every list read carries both (`GET /api/lists`, `GET /api/v1/lists`, `GET|PUT /api/v1/lists/{id}`
and the live `v1List`). `sortBy` and the `filter*` fields are the caller's own view.
`followsDefaultView` is `true` when they have none and see the list's default (ADEV-697).
`listDefaultView` (ADEV-1711) is that default whatever the caller's view is: `{ sortBy,
filterPriority, filterAssignee, filterDueDate, filterCompletion, filterRepeating, filterAssignedBy,
filterInLists }`, each `null` when not set. It is `null` as a whole when the list has no default: no
filter is set and the sort is unset or `auto`. Absent means the server did not say. It is read-only;
an owner or admin sets the default with `defaultView` on `PUT /api/v1/lists/{id}`.

### POST `/api/v1/lists` — `projectId`
Optional. Creates the list **in** that project in the same write (no create-then-PUT). The
caller must be the project's owner, admin or member, else 403 `PROJECT_CREATE_FORBIDDEN`;
unknown project is 404. Gated by Project Mode like `/api/v1/projects`.

### POST `/api/v1/lists` — `memberIds`, `adminIds`, `memberEmails`
Optional string arrays: who is on the new list (ADEV-1488). `memberIds` and `adminIds` are user
ids; somebody in both is an admin. An address in `memberEmails` that has an account joins as a
member; one that has none is sent an invitation, pending until they accept it. **An account that has
not verified its address counts as none**, here and wherever somebody is added by address, and the
answer does not say so (ADEV-1626). Nothing is created
when a value is malformed (400), when somebody else's personal agent is named (403), or when the
invitations pass the hourly limit (429). `color`, when sent, must be `#rrggbb` (400). The legacy
`POST /api/lists` follows the same rules.

### DELETE `/api/lists/{id}`
Delete a list.

### PUT `/api/lists/{id}/invite`
Invite users to a list.

**Request:**
```json
{
  "emails": ["user@example.com"]
}
```

### DELETE `/api/lists/{id}/leave`
Leave a shared list.

### PUT `/api/lists/{id}/favorite`
Toggle list as favorite.

**Request:**
```json
{
  "favorite": true
}
```

---

## Project Board Endpoints

### GET|PUT `/api/v1/projects/{id}/board-rows`
Which lists the caller's multi-list project board shows as rows (AWTD-1660),
saved per person per project so the choice follows them across devices. Rows
draw in the saved order; the board's status columns are the project's own
(`getProjectBoardColumns`).

- Gated on Project Mode: 404 when the deployment does not ship it, 403
  `reason: "not_granted"` when the caller has not been given it.
- The project's owner or a member only (otherwise 403; unknown project 404).
- `GET` scope `projects:read`; `PUT` scope `projects:write`.

**GET response:** `listIds` is `null` when nothing has been saved, which a
client draws as the project's own lists. Saved ids the caller can no longer see
are left out.
```json
{ "listIds": ["list-a", "list-b"], "meta": { "apiVersion": "v1" } }
```

**PUT request:** at most 100 ids, de-duplicated in order. `[]` is an empty
board. Any list the caller cannot see refuses the whole write with 403 and is
named in `listIds`.
```json
{ "listIds": ["list-b", "list-a"] }
```

**The project view (ADEV-735).** The same row saves how the person views the project (core's
`project_view` rule). `GET` also returns `view`, every key `null` when nothing is saved (the
platform's default view):
```json
{ "listIds": null, "view": { "viewMode": "board", "sortBy": "list", "filterPriority": null,
  "filterAssignee": null, "filterDueDate": null, "filterCompletion": null, "filterRepeating": null,
  "filterAssignedBy": null, "filterInLists": null, "filterHiddenStatuses": null,
  "defaultListId": "list-a" },
  "meta": { "apiVersion": "v1" } }
```
`PUT` takes any of these keys beside, or without, `listIds`. A key left out stays as saved; `null`
clears it. Saving only view keys does not choose rows: `listIds` stays `null`, in the `PUT` answer too
(ADEV-1442). `viewMode` is `list` or `board`. `sortBy` is a list's order (`auto`, `priority`, `when`,
`completedAt`, `manual`, `createdAt`, `policy`) or `list` (group by list); anything else is 400. The
`filter*` keys are the strings `UserListViewPreference` stores, at most 2000 characters.
`filterHiddenStatuses` (ADEV-1443) is the board columns to hide, comma-separated: a state role,
`__inbox__` or `__done__`.
`defaultListId` is a list the caller can see (else 403, named in `listIds`); a saved one that later
becomes invisible reads as `null`. A body with none of these and no `listIds` is 400.

### GET|PUT `/api/v1/lists/{id}/orchestration-policy` and `/api/v1/projects/{id}/orchestration-policy`
The orchestration policy (AWTD-1693; rules in astrid-core's [ORCHESTRATION_POLICY.md](https://github.com/Graceful-Tools/astrid-core/blob/main/docs/ORCHESTRATION_POLICY.md), D71).
It decides who takes unassigned Ready work, what an agent may do alone (merge, deploy, migrate
additive or destructive, release, spend, each `allowed`, `ask` or `never`), and who it asks. A
project stores one policy and each list may override it field by field. An absent key inherits.
Nothing stored is the core's default, which is today's behaviour: every action `never`, any agent
claims, questions go to the list owner.

- **List.** `GET` (scope `lists:read`) is open to anyone with a role on the list, agents included,
  and is 404 otherwise, public lists too. `PUT` (scope `lists:write`) is for the list's owner or an
  admin (`canEditListSettings`).
- **Project.** `GET` (scope `projects:read`) is for its owner and members. `PUT` (scope
  `projects:write`) is for its owner or an admin (`canUserManageProject`).
- **An agent never writes a policy**, whatever its token's scopes: 403.
- **The trade-off policy** (ADEV-281, core D72, `docs/specs/GOALS_GUARDRAILS_SIGNALS.md` → 6) is a `tradeoff` key
  beside `routing`, `autonomy` and `escalation`: `{ goalOrder?, risk?: { reviewAt?, refuseAt? }, guardrail?:
  { reviewAtBreachProbability?, refuseAtBreachProbability? }, experimentFirst?: { confidenceBelow?, riskAtLeast? },
  minConfidenceToAct? }`, levels being `low`, `medium` or `high` and probabilities 0 to 1. **Nothing stored is no
  policy**: `effective.tradeoff` is absent, no estimate is labelled and the Policy sort is not offered. A stored
  `{}` states one, on the defaults. Three actions join `autonomy`, each `never` by default: `promoteIdea` (moving
  a `do-now` idea, with confidence at least `minConfidenceToAct`, to Ready), `experimentStart` and `experimentStop`.
  A write that changes `tradeoff` queues a bounded re-evaluation of the project's latest estimates; stored labels
  follow within a job or two.
- **Acting on a label** (ADEV-284). `POST /api/v1/tasks/{id}/approvals` accepts `promoteIdea`, `experimentStart` and
  `experimentStop` beside `deploy` and `migrate`. For these the card's `sha` is a 40-hex **digest of the estimate or
  experiment snapshot** it was asked about, not a commit; a newer snapshot has a new digest and needs a new card, and
  approving a card whose digest is no longer current answers 409 `STALE_SNAPSHOT`. The server asks the policy on its own
  when an estimate is labelled `do-now` or an experiment's recommendation is `start`/`stop`: `allowed` moves the idea
  to Ready or calls the service's `/experiments/action`, `ask` posts the card first, `never` (the default) leaves a
  recommendation. An estimate below `minConfidenceToAct`, and any built-in estimate, never acts, and any error resolving
  the policy is `never`.
- `PUT { "policy": <PolicyOverride> | null }`. `null` clears it. A value the rules do not know
  (`"merge": "sometimes"`, a probability of 1.5) is a 400, and so is an unknown key. People named under `escalation` must
  be on the list, or on one of the project's boards.

**List GET / PUT response:** `effective` is resolved by astrid-core (`orchestrationPolicy`).
`engine` is `core`, or `typescript` if the vendored build could not answer and the mirror did.
```json
{
  "listId": "l1", "projectId": "p1",
  "project": { "autonomy": { "merge": "allowed", "deploy": "allowed" } },
  "list": { "autonomy": { "merge": "ask" } },
  "effective": {
    "routing": { "assignTo": null, "agents": null },
    "autonomy": { "merge": "ask", "deploy": "allowed", "migrate": { "additive": "never", "destructive": "never" }, "release": "never", "spend": "never", "promoteIdea": "never", "experimentStart": "never", "experimentStop": "never" },
    "escalation": { "to": "listOwner" }
  },
  "engine": "core",
  "canEdit": { "list": true, "project": false },
  "meta": { "apiVersion": "v1" }
}
```
The project routes answer `{ projectId, project, effective, engine, canEdit, meta }`, where
`effective` is the project's policy over the default. Over MCP, agents read it with
`get_orchestration_policy { listId | taskId }`.

### GET|PUT `/api/v1/projects/{id}/goals` and GET `/api/v1/lists/{id}/goals`
A project's goals and guardrails (ADEV-179): what it is for and what it must not do, read by the
people and agents working in it so guidance can stay short. Stated per project; a list answers its
project's. Shape and rules: `lib/goals-guardrails.ts`, the one place they are read.

- **Project.** `GET` (scope `projects:read`) is for everyone working in the project: its owner, its
  members and anyone with a role on one of its lists, agents included; 404 otherwise. `PUT` (scope
  `projects:write`) is for its owner or an admin (`canUserManageProject`).
- **List.** `GET` (scope `lists:read`) for anyone with a role on the list. A list with no goals
  anywhere answers empty lists and `projectId: null`. `PUT` (scope `lists:write`, ADEV-476) is for
  whoever manages the list: a list in a project edits that project's goals; on a list in no project
  the first save that states anything gives it a project of its own (`goalsOnly`: not a board, not a
  group, no task-ID prefix, the list's `projectId` stays null) and `projectId` then fills in.
- **An agent never writes them**, whatever its token's scopes: 403. Guardrails bound what agents do.
- `PUT { goals, guardrails }` replaces both. The server trims every field, drops items with a blank
  statement and empty optional fields, defaults `kind` to `stated`, and gives each item without an
  id the first free `g1, g2…` / `r1, r2…`. `null`, or both lists empty, clears it. Limits: 12 goals,
  20 guardrails, 500 characters a statement, 120 a measure, target or current value; a duplicate id
  or an unknown `kind` is a 400.
- Clients only display and send: all normalising is the server's, so there is no contract fixture.
  Show goals in order with their measure, `Target: …` and `Now: …`; mark `enforced` guardrails.

**Response** (lists add `listId`; `projectName` and `projectId` are null for a list in no project):
```json
{
  "projectId": "p1", "projectName": "Fund",
  "goals": [{ "id": "returns", "statement": "Maximise long-term returns", "measure": "IRR", "target": "≥ 8%/yr", "current": "6.1%" }],
  "guardrails": [
    { "id": "law", "statement": "Break no applicable laws", "kind": "stated" },
    { "id": "r1", "statement": "No more than 20% in one position", "kind": "enforced" }
  ],
  "canEdit": true,
  "meta": { "apiVersion": "v1", "authSource": "oauth" }
}
```
`stated` guardrails are judged by whoever reads them; `enforced` ones are meant for a program to
check (ADEV-182). Agents get the same statement in their prompt and payloads (`projectGoals` on the
webhook task and the agent queue), and over MCP with `get_project_goals { listId | projectId | taskId }`.

**Measures and enforced checks (ADEV-182).**
- `PUT /api/v1/projects/{id}/goals/{goalId}/measure { current, taskId? }` records a goal's new value
  and answers like GET. Open to everyone working in the project, agents and scripts included (scope
  `projects:write`); the goal keeps its latest 20 changes in `history: [{ value, by, at, taskId? }]`
  (`by` is a user id or an agent mailbox). A `current` changed through `PUT …/goals` is recorded the
  same way; a submitted `history` is ignored. MCP: `update_goal_measure { goalId, current, projectId |
  listId | taskId }`.
- **Linking a goal or guardrail to a measurement service (ADEV-358).** Over the API, put
  `metric.source: { connectorId, metricKey }` on a goal, or a `{ type: "metric", source, op, threshold }`
  check on an enforced guardrail, in `PUT …/goals`; `GET …/connectors` lists the connector ids. MCP:
  `list_project_connectors { projectId | listId | taskId }` and `link_measurement_source { goalId |
  guardrailId, connectorId, metricKey, direction?, op?, threshold?, unit?, staleAfterHours?, … }`, which
  read the statement, change that one item and write it back. Same permissions as the PUT: a project
  owner or admin's own connection; an agent's credentials get a 403.
- **Goal-signal MCP tools (ADEV-283).** `link_task_goal { taskId, goalId, projectId? }` (adds to the
  task's own links over `PUT tasks/:id/goals`), `get_task_estimate { taskId, projectId? }`,
  `request_estimate { taskId, estimator?, projectId? }`, `link_task_experiment { taskId, kind, … }` and
  `get_experiment_status { taskId }`, proxies over `tasks/:id/{goals,estimates,experiment}`. Replies are
  wrapped in `<untrusted_goal_signals>`. No tool writes an estimate, policy or connector. **Behaviour
  change:** `POST tasks/:id/estimates` from an agent that resolves to the built-in estimator returns
  `403 { reason: "spend_not_allowed" }` unless every board the task is on lets that agent `spend` alone.
- **Target date (ADEV-359).** A goal may carry `targetDate: "YYYY-MM-DD"`, the day its `target` should be
  hit. Optional; absent means no date. Anything not a `YYYY-MM-DD` day is a 400 on `PUT …/goals`.
- **Typed metric (ADEV-270).** A goal may carry `metric: { unit?, direction: "up" | "down", target?,
  baseline?, current?, measuredAt?, source?: { connectorId, metricKey }, staleAfterHours? }` beside its
  free text. `current` and `measuredAt` are the server's: a `PUT …/goals` never overwrites them.
  `direction: "down"` is met at or below `target`. **A `PUT …/goals` that leaves `metric` out keeps the
  stored block; an explicit `metric: null` clears it.** Without `metric` a goal reads exactly as before
  (first number in `target` / `current`). History entries gain `num?`, `source?: "human" | "agent" |
  "push" | "pull"` and `externalId?`.
- The measure `PUT` also accepts `{ value, unit?, at?, externalId?, taskId? }` (`value` a number or numeric
  string; `at` an ISO time, default now). It records `num`, and updates `metric.current` / `measuredAt` when
  the goal has a `metric`. **A repeated `externalId` already in the goal's history is a no-op** (200, same
  body). `{ current }` still works.
- The measure `PUT` also accepts `{ state: "ok" | "breached", at?, externalId?, taskId? }` in place of
  `value` (ADEV-445), for a goal whose source answers a state. Needs the goal to have a `metric`; it sets
  `metric.state` and drops `metric.current`. Sending both `value` and `state` is a 400. A guardrail's metric
  check may likewise omit `op` / `threshold` and read a `state`: `breached` is a violation.
- GET adds `workByGoal: { [goalId]: taskCount }`: tasks of the project linked to the goal (see
  *Goal links* below), directly or through a list. Agents end a completion or handback report with a
  `GOAL: g1, g2` line, which links the task.
- An `enforced` guardrail may carry `check: { type: "policy", field, atLeast: "ask" | "never" }`
  (`field` is `merge`, `deploy`, `migrateAdditive`, `migrateDestructive`, `release` or `spend`). It is
  violated while the board's effective orchestration policy lets agents do `field` more freely than
  `atLeast`; `scripts/land-and-deploy.ts` then holds the merge, or the deploy and its migrations, and
  names the guardrail in the run summary. Custom script checks are not built yet.

### GET|PUT|DELETE `/api/v1/tasks/{id}/goals` and `/api/v1/lists/{id}/goal-links`
*Goal links* (ADEV-271, spec: `docs/specs/GOALS_GUARDRAILS_SIGNALS.md`): which of its project's goals a
task or a list serves. Project Mode only (404 where it is compiled out, 403 `not_granted` without it).

- **Task.** `GET` (scope `tasks:read`) answers `{ taskId, links }`: the task's own links plus the links of
  its lists in the same project, computed on read, never copied down. Each link is `{ projectId,
  projectName, goalId, statement, via: "task" | "list", listId?, source: "person" | "agent" | "report" }`.
  A link to a goal id the project no longer states is left out.
- `PUT { goalIds: ["g1"], projectId? }` (scope `tasks:write`) replaces the task's **own** links in one
  project (`[]` clears them). `projectId` is needed only when the task's lists span several projects.
  `DELETE { goalId | goalIds, projectId? }` removes own links; one inherited from a list is removed on
  the list. Anyone who can write the task may do both, agents included (stored as `source: "agent"`).
- **List.** `GET` (scope `lists:read`) answers `{ listId, projectId, links }` to anyone with a role on
  the list. `PUT { goalIds }` and `DELETE { goalId | goalIds }` (scope `lists:write`) need list admin
  (`canUserManageList`): 403 otherwise. A list in no project answers `projectId: null`.
- A `goalId` the project does not state is a 400. Deleting a goal in `PUT /projects/{id}/goals` deletes
  its links in the same transaction.
- **The `GOAL: g1, g2` comment line still works**: creating a comment with it upserts a task link with
  `source: "report"` (a link made by a person or agent is never rewritten). `workByGoal` on the goals
  routes counts linked tasks, directly or through a list. `scripts/backfill-goal-links.ts` links the
  reports written before the table existed.

### GET|POST `/api/v1/tasks/{id}/estimates`
What a task would do for its project's goals and guardrails (ADEV-278, docs/specs/GOALS_GUARDRAILS_SIGNALS.md).
Behind the goal-signals gate: capability off is 404, flag off is 403 `not_granted`. `projectId` is needed only
when the task's lists span several projects. Rows are append-only in `TaskEstimate`.
- `GET` answers `{ taskId, latest, history }` (newest first, at most 20). An estimate is `{ id, source:
  "builtin_llm" | "service:<key>" | "human", goalImpacts, guardrailImpacts, risk, costMicrocents, effortHours,
  reach, confidence, rationale, rough, label, labelReasons, createdAt }`. A missing section is "not estimated", never zero.
  `rationale` is plain text: show it as text and quote it to an agent as data.
- **`label` and `labelReasons`** (ADEV-281) are the trade-off policy's answer, written by the server when the
  estimate arrives and again when the policy changes: `label` is `do-now`, `experiment-first`, `needs-review` or
  `dont`, and each reason is `{ code, …values }` (`guardrailAtReview { guardrailId, breachProbability, threshold }`),
  worded by the client. **Both are `null` where no `tradeoff` policy is stated.** The sort key is not on this
  route: it is on `GET /api/v1/tasks?include=estimate`, below.
- `POST { estimator?: "builtin" | "<service key>", projectId? }` asks an estimator. 201 `{ estimate }`; 202
  `{ pending: true }` when a service answered 202 (the server polls it through the Job queue and writes the row
  when it is ready); 409 `no_api_key` when the built-in estimator needs the caller's own AI key; 422
  `empty_estimate` when nothing usable came back; 502 `estimator_failed`. An agent may ask.
- `POST { source: "human", goalImpacts?, guardrailImpacts?, risk?, costMicrocents?, effortHours?, reach?,
  confidence?, rationale? }` records a person's estimate. **An agent gets 403**: an agent never writes an estimate.
- Every estimator reply is validated: ids not stated by the project are dropped, numbers clamped, strings
  capped. The built-in estimator is forced to `confidence: "low"`; its card shows ranges under a "rough
  estimate" tag (`rough: true`). Cost also writes `Task.costEstimateMicrocents` (source `model`, or `human`)
  and never replaces a human value with a model one.

### GET `/api/v1/tasks?include=estimate`
Each task's latest trade-off label and sort key (ADEV-281), for the **Policy** sort. Opt-in, like `include=fields`,
because the full task response is near its wire budget and only that sort reads them. A task carries
`estimate: { label, labelReasons, sortKey }` only when its latest estimate has a label, so there is **no key at all**
on a project with no policy. `sortKey` is a list of integers compared lexicographically, smaller first; a client
compares it and never derives it (astrid-core `sort_by_setting`, the `policy` arm). A list saved as `sortBy:
"policy"` reads as Auto on a client that does not know it.

### GET `/api/v1/tasks?include=commentStamp`
Each task's `commentStamp` (ADEV-1425): an opaque string that changes when a comment is added, edited or
deleted. A comment does not move its task's `updatedAt`, so `updatedSince` misses it. A poller keeps the stamp
with the comments it read and reads them again only when the stamp differs. Opt-in and combinable. **Absent**
means unknown (not asked for, or the read failed): read the comments.

### `assignedBy` / `assignedAt` on task reads (ADEV-393)
Who gave a task its **current** assignee, and when — so "Reply, Reassign & Ready" (web
`lib/reply-hand-back.ts`, iOS `ReplyHandBack.swift`) can hand a task back to an agent that assigned
it without commenting. Additive and nullable.

```json
"assignedBy": { "id": "ai-agent-claude", "name": "Claude Agent", "image": null, "isAIAgent": true },
"assignedAt": "2026-11-28T10:00:00.000Z"
```

- **Always present** (null when unknown) on `GET /api/v1/tasks/{id}`, the `PUT /api/v1/tasks/{id}`
  response, and the SSE `task_created` / `task_updated` events' `data.v1Task`.
- **Opt-in** on `GET /api/v1/tasks?include=assignedBy` (combinable: `include=fields,assignedBy`), for the wire
  budget reason as `include=estimate`. Without it the keys are absent; apply absent as unchanged.
  My Tasks' "Assigned to me by others" needs it: `includeAssigned` (`none`, `recent` or `all`) on
  `GET|PATCH /api/v1/users/me/my-tasks-preferences`. Left out of a PATCH it is kept; another value is a 400.
- The value is the newest `TaskEvent` of kind `assigned` whose `to` is the task's current
  `assigneeId` and whose actor is known (`lib/tasks/task-assigned-by.ts`). An agent writing through
  the v1 API with an agent-bound credential or `aiAgentId` is recorded as the agent (actorType
  `agent`, id `ai-agent-*`); one that does neither is recorded as the credential's owner.
- Creation records no event, so a task **born** assigned carries `null` until someone reassigns it.
- `assignedBy` never carries an email. A failed history read yields nulls, never a failed read.

### GET|POST|DELETE `/api/v1/tasks/{id}/experiment`, POST `…/experiment/refresh`
A task's experiment links and post-deploy verification windows (ADEV-279, spec:
`docs/specs/GOALS_GUARDRAILS_SIGNALS.md` → *5. Experiments and verification*, *7. The Pending results lane*).
Behind the goal-signals gate (404 where the capability is off, 403 `not_granted` without the flag), which is
read per project from its owner by the settle job. Rows are in `TaskExperiment`. `projectId` is needed only when
the task's lists span several projects. **Astrid computes no statistics**: an experiment's deltas, intervals,
significance, verdict and recommendation are its service's, stored as given (clipped), never recomputed.
- `GET` answers `{ experiments, inResultsColumn }`. A link is `{ id, kind: "experiment" | "verification",
  connectorId, externalKey, url, state: "pending" | "running" | "concluded" | "stopped" | "unknown", verdict:
  "improving" | "flat" | "regressing" | "inconclusive" | null, recommendation: { action, reason } | null, metrics,
  findings, startedAt, decideBy, fetchedAt, stale, lastError }`. `stale` is "no data since `fetchedAt`" (48 h).
- `POST { kind: "experiment", connectorId, externalKey, url?, decideBy? }` links a task to an experiment on one of
  the project's `experiment` connectors (404 for any other). `POST { kind: "verification", days | decideBy }`
  starts a verification window and records the project's fresh goal and guardrail values now (the deploy); at
  `decideBy` the project's sources are read and compared: a guardrail breached or a goal regressed is `regressing`,
  otherwise `improving` if anything could be compared, else `inconclusive` (unknown is never a pass). 201
  `{ experiment }`. At most 10 links per task.
- `DELETE ?experimentId=` removes one link. `POST …/refresh` reads every open link now and answers the same view
  plus `lane`: what the lane rules did (`not-in-column`, `stay`, `completed`, `handed-back`, `skipped`).
- **A link reports on every board.** The moment one concludes, a system comment on the task names the verdict and
  the numbers. Nothing moves, completes or hands back a task that is not in the **Pending results** column.
- **In the column** (a board added it; no migration, gate, connector or link ever does): entering needs an open
  experiment or a verification with `decideBy` ahead, else 422 `RESULTS_NEEDS_CONDITION` (the client's cue to
  show the picker); entering unassigns the task and remembers the holder. Then `/api/cron/results-settle` (every
  15 minutes, bounded, stalest link first) or a Refresh asks astrid-core's `resultsSettle`: every link
  `improving` completes the task with a system comment and a goal measurement naming the task; a regression, an
  inconclusive result at `decideBy`, or a source silent past `decideBy` hands the task back to the policy's
  escalation target with a Decision (iterate, roll back, ship anyway). Nothing rolls back automatically.

### GET `/api/v1/lists/{id}/agents` and `/api/v1/projects/{id}/agents`
Which agents are alive (AWTD-1697, ADEV-1684): `{ roster: { expectedIntervalSeconds, agents, readyWait } }`.
Each of `agents` is `{ agent: { id, name, email, image }, lastQueueCheckAt, lastHeartbeatAt, lastSeenAt,
state, heldTask }`, with `state` `active` or `quiet` and `heldTask` `{ id, identifier, title }` or null.
`readyWait` is `{ count, oldestSince, reason }` when Ready work has waited past the pickup time, else null.

- **List.** Scope `lists:read`; for anyone who may see the list's tasks, otherwise 404.
- **Project.** Scopes `projects:read` and `lists:read`; for the project's people, otherwise 404. It covers
  the project's lists whose tasks the caller may see, each agent once, last seen on any of them.

Server: `services/agent-presence.service.ts`.

### Project people: `/api/v1/projects/{id}/members`, `/leave`, `/invitations` (ADEV-1581)
Who is in a project, and so on every list in it. Needs Project Mode and the `project_members` flag
(`GET /api/v1/features`), which is **off** for everyone; without either, 403 `not_granted`. Turning the
flag off never takes access away. The rules are `docs/specs/PROJECT_MEMBERSHIP.md`.

| Route | Scope | Answers |
|---|---|---|
| `GET /api/v1/projects/{id}/members` | `projects:read` | `{ members: [{ user: { id, name, email, image, isAIAgent, agent? }, role }], invitations?, canManage, canAddOwnAgent }`. `role` is `owner`, `admin` or `member`. `invitations` (`{ id, email, role, createdAt, expiresAt }`) only when `canManage` |
| `POST /api/v1/projects/{id}/members` `{ userId \| email, role? }` | `projects:write` | `{ member }`, or `{ invitation }` for an address with no account, or one whose account has not verified it, which is sent an email. `role` is `member` (default) or `admin`. Somebody already in stays as they are |
| `PATCH /api/v1/projects/{id}/members/{userId}` `{ role }` | `projects:write` | `{ member }` |
| `DELETE /api/v1/projects/{id}/members/{userId}?alsoFromLists=true` | `projects:write` | `{ stillOnLists: [{ id, name }] }`: where a seat of their own keeps them. `alsoFromLists` also takes the seats the caller may manage |
| `POST /api/v1/projects/{id}/leave` | `projects:write` | `{ stillOnLists }` |
| `PATCH /api/v1/projects/{id}/invitations/{invitationId}` `{ role }` | `projects:write` | `{ invitation }` |
| `DELETE /api/v1/projects/{id}/invitations/{invitationId}` | `projects:write` | `{ success: true }`, cancelled |

The project's owner and admins manage people; members may read and leave.

**Agents join at once, by `userId` or address** (ADEV-1683), and are then on every list of the project.
A shared agent is added by whoever manages the project's people. A personal one is added by the person
it belongs to, whatever their role (`canAddOwnAgent`), and by nobody else. Removing one is open to the
same people, and managers may take out a personal agent too. It is always a `member`. When its owner
leaves or is removed it goes with them, in the same step. Unfinished tasks it can no longer open go
back to Ready with a comment, as they do when a list moves out or the project is deleted. Only the
owner gives a personal agent work until they choose otherwise for the project (`projectWorkFrom`, under
*Custom agents*). The `user` of a member row in `GET /api/v1/projects` has `agent` as well.

| Refusal | Status and `code` |
|---|---|
| Not in the project, or no such project | 404 `PROJECT_NOT_FOUND` |
| In it, but may not manage people | 403 `PROJECT_MEMBERS_FORBIDDEN` |
| The owner: change, remove or leave | 409 `PROJECT_OWNER_FIXED` |
| The named person is not in the project | 404 `PROJECT_MEMBER_NOT_FOUND` |
| `userId` of somebody the caller shares no list or project with. Use their address | 404 `PERSON_NOT_FOUND` |
| Somebody else's agent, one whose owner is not known, or an agent address with no account | 403 `AGENT_NOT_YOURS` |
| An agent as an admin | 400 `AGENTS_ARE_MEMBERS` |
| A GitHub-backed board; a project that only holds one list's goals | 409 `PROJECT_MEMBERS_ON_GITHUB`, `PROJECT_IS_GOALS_ONLY` |
| Over the hourly limit, shared with list invitations. Every add by `email` counts | 429 `INVITE_LIMIT`, with `Retry-After` |
| The invitation is not pending | 404 `PROJECT_INVITATION_NOT_FOUND` |
| A body that cannot be read | 400 `INVALID_REQUEST` |

The invitation (type `PROJECT_SHARING`, seven days) is accepted at `/api/invitations/{token}` like a
list's; `GET` there adds `projectName`. It is good only while its sender may still invite: 410
`INVITATION_NOT_VALID` after that. Removing somebody, or their leaving, cancels one still pending for
their address.

MCP: `get_project_members`, `add_project_member`, `update_project_member`, `remove_project_member`
(also leaves, for oneself) and `get_list_members` call these routes. A refusal's text ends with its code.

### Project connectors: `/api/v1/projects/{id}/connectors`
A project's bindings to outside services (ADEV-277, spec: `docs/specs/GOALS_GUARDRAILS_SIGNALS.md` →
*Connectors*). Behind the Goal Signals gate (404 where the capability is off, 403 `not_granted` without
the flag). **Owner or admin only, never an agent**: a plain member gets 403, a stranger 404, an agent
403 on every route here.

- `GET` (scope `projects:read`) answers `{ connectors }`. `POST { kind, serviceKey, name?, endpointUrl?,
  credential? }` (scope `projects:write`, 201) adds one. `kind` is `metric`, `experiment` or
  `estimator`. `serviceKey` is a key the environment defines (`/api/v1/capabilities` → `goalSignals`) or
  `custom`, which needs `endpointUrl` (https, public: the outbound guard refuses a private address) and
  only where `ASTRID_SIGNALS_ALLOW_CUSTOM_ENDPOINTS` is on. A service from the environment takes no
  `endpointUrl` or `credential`.
- A connector is `{ id, projectId, kind, serviceKey, name, endpointUrl, hasCredential, state: "ok" |
  "error", lastOkAt, lastError, createdAt }`. **The credential is stored encrypted and never returned.**
- `PATCH …/{connectorId} { name?, endpointUrl?, credential? }` (`credential: null` removes it) and
  `DELETE …/{connectorId}`. Removing a connector leaves a goal bound to it as it was: its reading ages
  into "unknown".
- `POST …/{connectorId}/test { metricKey? }` calls the service once and answers `{ ok, error, reading,
  connector }`; a failed call is a 200 with `ok: false`. The outcome is recorded on the connector.
- **Reading metrics.** A goal's `metric.source { connectorId, metricKey }` is read from a `metric`
  connector by `/api/cron/goal-signals-poll` (every 15 minutes, bounded, stalest connector first) over
  `astrid.metric-source/v1`: `POST {base}/metrics/query`, signed (`X-Astrid-Signature`,
  `X-Astrid-Timestamp`) with the credential as bearer, 10 s and 256 KB, no redirects. A fresh reading is
  written as a measurement with `source: "pull"`; one past `staleAfterHours` (default 48), `no_data` and
  `unknown_metric` write nothing, so the value ages into unknown. 4xx is recorded in `lastError` and not
  retried, 429 waits out `Retry-After`, 5xx and timeouts are retried by the next poll.
- **Metric guardrail check.** An enforced guardrail may carry `check: { type: "metric", source: {
  connectorId, metricKey }, op: "<=" | ">=", threshold, unit?, staleAfterHours? }`. `current` and
  `measuredAt` on it are written by the server and kept across a goals `PUT`. It is violated while the
  fresh reading is outside the threshold, **and while the reading is missing or stale: unknown is never
  passing.** Unlike a policy check it is not about one action, so it holds every merge, deploy and
  migration the project's tasks would make.

---

## Board Art Endpoints

### GET `/api/v1/empathy-art`

The high-fidelity empathy-state frames for empty board columns (ADEV-142, iOS ADEV-127). No
authentication. **Optional for every client:** when the request fails or a frame isn't cached,
show the built-in art. Fetch it while idle, never block a board on it.

```json
{
  "version": 1,
  "revision": "<sha256 over the set>",
  "metaphors": ["race", "wall", "chef", "garden", "hike"],
  "states": ["inbox", "ready", "doing", "waiting", "done", "deciding"],
  "frames": [
    { "metaphor": "race", "state": "ready", "url": "https://…/images/empathy-art/race-ready.<hash12>.webp", "sha256": "…", "bytes": 98123 },
    { "metaphor": "race", "state": "doing", "url": "https://…/race-doing.<hash12>.webp", "sha256": "…", "bytes": 110922,
      "marker": "gear", "bare": { "url": "https://…/race-doing-bare.<hash12>.webp", "sha256": "…", "bytes": 100302 } }
  ],
  "markers": {
    "box": { "left": 0.73, "top": 0.025, "size": 0.23 },
    "sprites": { "bulb": ["bulb-lit", "bulb-off"], "gear": ["gear"], "hourglass": ["hourglass-half", "hourglass-full", "hourglass-empty"] },
    "files": [{ "name": "gear", "url": "https://…/images/empathy-art/marker-gear.<hash12>.webp", "sha256": "…", "bytes": 33692 }]
  }
}
```

- One frame per metaphor × state (30): a 1024² transparent WebP of about 100 KB. States are
  appended; a client skips a state it does not know and keeps drawing the rest.
- **Moving markers (ADEV-604), additive.** Each frame has its state marker painted top right.
  Inbox's bulb, Doing's gear and Waiting's hourglass can move: those frames carry `marker` and a
  `bare` copy with no marker. A client that animates draws `bare` and lays the marker's sprites
  over it in `markers.box` (fractions of the frame's side, from its top-left). The first sprite is
  the still pose painted into `url`, which is what to show under reduced motion. The gear turns;
  the hourglass shows full, half and empty, then turns over; the bulb flickers off and back on.
  A client that ignores `markers` draws `url` and shows the same picture standing still.
- Frame URLs carry their content hash and are served `immutable`; cache them forever. Refetch
  frames only when `revision` changes. The response has `ETag: "<revision>"` and answers `304`
  to a matching `If-None-Match`.
- New metaphors are appended to `metaphors`; a client must use the array it receives, not a
  built-in count, so the rotation stays in step with other clients.

**Which frame a column shows.** A list's metaphor for the day is

```
metaphors[(fnv1a32(utf8(listId)) + floor(epochMs / 86400000)) % metaphors.length]
```

FNV-1a 32-bit (offset `0x811c9dc5`, prime `0x01000193`) over the list id exactly as the server
sends it; the day changes at 00:00 UTC; the sum has no 32-bit wraparound. The column's state:
Done (completed tasks) → `done`; Inbox (`statusRole` null) → `inbox`; `ready`, `doing`, `waiting` →
themselves; a column someone added → `deciding` when its name (or, without one, its role) reads
as testing or experimenting: any word starting `test`, `experiment` or `trial`, the word `qa`, or
A/B (`ab`, or `a` then `b`, as in "A/B" or "a-b"), with words split on anything not a letter or a
digit, case ignored. Any other column someone added ("Pending results") has no art (ADEV-604). Implementation: `lib/empathy-art/rules.ts`; cases every
port must reproduce: `contracts/fixtures/empathy-art.json`.

The art is drawn in [astrid-ios](https://github.com/Graceful-Tools/astrid-ios/tree/main/docs/design/empathy-states/hifi/webp) and copied here with
`npx tsx scripts/import-empathy-art.ts`, which also regenerates `lib/empathy-art/frames.json`.

---

## Comment Endpoints

### GET `/api/tasks/{taskId}/comments`
Get comments for a task.

**Response:**
```json
{
  "comments": [
    {
      "id": "string",
      "content": "string",
      "type": "TEXT",
      "taskId": "string",
      "authorId": "string",
      "createdAt": "2024-01-01T00:00:00Z",
      "updatedAt": "2024-01-01T00:00:00Z",
      "author": { "id": "string", "name": "string", "email": "string" }
    }
  ]
}
```

### POST `/api/tasks/{taskId}/comments`
Create a comment on a task. Supports file attachments via `fileId`.

**Request:**
```json
{
  "content": "string",
  "type": "TEXT | IMAGE | FILE | CODE | AUDIO | VIDEO",
  "fileId": "string (optional - SecureFile ID to attach)",
  "parentCommentId": "string (optional - for threaded replies)"
}
```

**Notes:**
- `content` is required unless `fileId` is provided
- `fileId` links an existing SecureFile to the comment
- Files can be from the user's uploads or from chat channels the user has access to

For v1 task updates, task comments, and attachment uploads, an MCP access token
bound to an agent attributes the write to that agent. If `aiAgentId` is supplied,
it must match the token's bound agent; an unbound MCP token cannot select one.
Mismatches are rejected with 400.

### POST `/api/v1/tasks/{taskId}/attachment-uploads`
Mint a ticket to upload one image to a task (OAuth/API clients and MCP `create_task_attachment_upload`). Scope `comments:write`; caller must have task access. `taskId` may be an identifier such as `AWTD-1172`.

**Request:**
```json
{
  "fileName": "shot.png",
  "mimeType": "image/png (optional; png | jpeg | gif | webp, derived from extension)",
  "caption": "string (optional, max 1000; default 'Attached: <fileName>')",
  "clientRequestId": "string (optional idempotency key)",
  "aiAgentId": "string (optional; agent author, as on comments)"
}
```

**Response (201):**
```json
{
  "taskId": "uuid", "fileName": "shot.png", "mimeType": "image/png", "clientRequestId": "string",
  "upload": {
    "method": "PUT",
    "url": "https://<host>/api/v1/attachment-uploads",
    "headers": { "X-Upload-Ticket": "<signed ticket>", "Content-Type": "image/png" },
    "expiresAt": "ISO-8601 (15 min)",
    "maxBytes": 4194304
  }
}
```
Errors: 400 (unsupported type incl. SVG, extension/type mismatch, path in name, caption too long, bad `aiAgentId`), 404 (no task access).

### PUT `/api/v1/attachment-uploads`
Upload the raw image bytes with the `upload.headers` above. The ticket is the credential (no OAuth header). Bytes are magic-number checked against the ticket's type; task access is re-checked. Stores a SecureFile and posts an `ATTACHMENT` comment on the task.

- **201** `{ comment, fileId, taskId }`; **200** same payload on a replay of the same ticket/`clientRequestId`
- **401** missing/tampered/expired ticket; **400** empty or non-image body; **404** access revoked; **413** over 4 MB

### PUT `/api/comments/{id}`
Update a comment.

**Request:**
```json
{
  "content": "string"
}
```

### DELETE `/api/comments/{id}`
Delete a comment.

---

## Reminder Endpoints

### GET `/api/reminders/status`
Get pending reminders for the current user.

### PUT `/api/reminders/{id}/dismiss`
Dismiss a reminder.

### PUT `/api/reminders/{id}/snooze`
Snooze a reminder.

**Request:**
```json
{
  "minutes": 15
}
```

---

## Notification Endpoints

### GET `/api/v1/notifications?unread=1&limit=50`
The caller's inbox, newest first, at most 100 rows: `{ notifications, unreadCount, meta }`. Scope `user:read`.

```json
{
  "id": "notification id",
  "userId": "the caller",
  "kind": "commented",
  "taskId": "task UUID",
  "commentId": null,
  "actorId": "user id",
  "actor": { "id": "user id", "name": "Claude" },
  "title": "Comment from Claude",
  "body": "\"Ready for review\" in ADEV-1 · Ship it",
  "readAt": null,
  "createdAt": "2026-12-29T02:27:31.308Z",
  "task": { "id": "task UUID", "identifier": "ADEV-1", "title": "Ship it", "completed": false },
  "chat": null
}
```

- `chat` (optional, ADEV-1701) is set when the row is about a chat message and not a task:
  `{ "channelId", "messageId", "listId" }`, with `kind: "mentioned"` and `task: null`. Opening the row opens
  that list's messages (web: `/lists/{listId}?messages=1`). `listId` is `null` for a person's own chat.
  Deleting the message deletes the row. Older servers do not send `chat`.
- `kind` is `assigned`, `mentioned`, `replied`, `commented`, `status_changed`, `completed` or `agent_quiet`.
- `actor` (optional, ADEV-1433) is who caused it. It is `null` when nobody did, the account is gone or it
  has no name; older servers do not send it. Draw `name` as sent: a shared agent is "Claude", not
  "Claude Agent", and a personal agent is named by the people on that task's lists, so compare by `id`.
- `title` and `body` (optional, ADEV-1695) are what the row says, in the caller's stored language. They are
  the words of its OS notification too, so draw them as sent and compose nothing. Older servers do not
  send them; then say "Comment from {name}", "Reply from {name}", "{name} mentioned you" and "Assigned by
  {name}" (web keys `notificationBell.from.*`), or the plain words (`notificationBell.kinds.*`).
- An `assigned` row whose task is still waiting on the caller says "{name} is waiting on you", with the
  question as its `body`. Once answered, it reads as a plain assignment again.

### PUT `/api/v1/notifications`
Clear (mark read) on every device: `{ "ids": ["…"] }`, `{ "taskIds": ["…"] }`, `{ "channelIds": ["…"] }` or
`{ "all": true }`; all but `all` may be sent together. Returns `{ updated }`. Scope `user:write`.

An OS notification stands for its whole task, so clear by `taskIds` when a person taps one, dismisses
one, or opens a row. A chat mention stands for its chat: clear it by `channelIds` (ADEV-1701). A due reminder (`action: "task_reminder"`) is not in this list: dealing with one
clears nothing here, and clearing here must not take one down.

What the person's other devices are told (ADEV-1695):
- **Over SSE**, `notifications_updated` with `{ "cleared": { "all", "taskIds", "channelIds", "unreadCount" } }`, or
  `{ "cleared": null }` when there is a new row. Read the list again; take down the OS notifications of
  `taskIds` and `channelIds`, or with `all: true` every one that has a task or a chat and is not a reminder.
- **By silent push**, to devices registered with `"clearsNotifications": true` on
  `POST /api/v1/users/me/apns-tokens` or `/fcm-tokens`. It carries `action: "notifications_cleared"`,
  `all`, `taskIds` and `channelIds` (at most 50 together) and `unreadCount`. Apple gets a
  `content-available` background push with these at the top level; Android gets a data-only message, so
  every value is a string and both id lists are comma-separated. A build that does not send the flag gets no such push. Send it on every registration:
  leaving it out turns it off.
- `POST /api/v1/users/me/apns-tokens` also answers `delivers`: whether this server is set up to send to
  Apple (ADEV-1757). While it is false or missing, the Apple apps post their own notification when a task
  starts waiting on the person; once it is true the push is the only one.
- Silent pushes can be delayed or dropped. On opening, also read the list and take down the OS
  notifications of tasks and chats that have only read rows.

What also pushes (ADEV-1701). A push and its row say the same and carry the same ids:
- Being assigned a task by somebody else, also when it is created: `action: "task_assigned"`, `taskId`. An agent handing
  a task back with a question sends `action: "waiting_on_you"` instead, never both. Imported tasks do neither.
- A comment that mentions you, replies to you, or is on a task assigned to you: `action: "comment"`, `taskId`, `commentId`.
- A chat mention: `action: "chat_mention"`, `channelId`, `messageId`, `listId`.

Other rows (a comment on a task you only follow, a status change, a quiet agent) show in the list without
a push. A due reminder pushes and has no row.

**Who gets which push.** Browsers get all of them. Android gets all but due reminders, which its app rings
itself (ADEV-1554). iPhone, iPad and Mac get only `waiting_on_you` (ADEV-1734), plus the silent clear above;
their app rings due reminders itself. Apple's payload has `aps.alert` and `aps.sound`, with `action`, `taskId`
and `url` at the top level.

---

## User Endpoints

### GET `/api/v1/users/search?q={query}`
Search for users by name or email. Requires the `user:read` scope. The response
also carries `listMemberCount` and a `meta` envelope.

> The legacy `GET /api/users/search` was removed (AWTD-839, 2026-11-14) after
> 28 days with no production traffic. Use this route.

**Query Parameters:**
- `q` (required): Search query (min 2 characters)
- `includeAIAgents` (optional): Include AI agent users
- `taskId` (optional): Filter by task context
- `listIds` (optional): Comma-separated list IDs

**Response:**
```json
{
  "users": [
    {
      "id": "string",
      "name": "string",
      "email": "string",
      "image": "string"
    }
  ]
}
```

With `listIds` or `taskId`, the people found are everyone on those lists, a project's owner and members
included (ADEV-1580). For somebody who is on a list of the project but not in the project, those people
come with an empty `email` and match `q` by name only.

A personal agent also carries `agent` (ADEV-1378); a person or a shared agent never does:

```json
{
  "agent": {
    "kind": "claude",
    "owner": { "id": "string", "name": "Jon" },
    "name": { "key": "agents.personal.name", "owner": "Jon", "agent": "Claude" },
    "isMine": false,
    "canAssign": false,
    "reason": { "code": "ownerOnly", "key": "agents.personal.only_owner", "owner": "Jon" }
  }
}
```

`name` is `{ "chosen": "…" }` when its owner named it. `key` and its arguments are astrid-core's, so
an app says the name and the reason in its own language. `canAssign` covers every list asked about;
with no list, only the owner may assign it.

### Personal agents: `/api/v1/custom-agents/*`

"Jon's Claude" is a custom agent with an owner and a kind (ADEV-1378). Rules: astrid-core
`personal_agents`. Server: `lib/custom-agents/personal-agent.ts`.

| Call | What it does |
|---|---|
| `POST /custom-agents/register` `{ kind, name?, listIds? }` | Creates it with an address nobody chooses. Returns `agent` (with `kind`, `ownerId`), `oauth` (the secret, once) and `config`. `kind` is `claude`, `copilot`, `codex`, `gemini`, `muse` or `custom`. The older `{ agentName, listIds? }` still works. |
| `GET /custom-agents/agents` | The caller's agents, with `kind`, `ownerId`, `chosenName`, `lists: [{ id, name, workFrom }]` (where it has a seat of its own) and `projects`, the same for each project it is in (ADEV-1683) |
| `PATCH /custom-agents/agents/:id` `{ name?, kind?, image?, workFrom?, projectWorkFrom? }` | Owner only (404 for anyone else). `name: null` goes back to the usual name. `workFrom` is `{ "<listId>": "onlyMe" \| "everyoneOnList" }`. `projectWorkFrom` is the same by project id, for every list in it; a seat of its own keeps its own choice on that list |
| `POST /lists/:id/members` `{ email }` | Anyone who can edit the list may add **their own** agent, as a `member`. Nobody may add somebody else's, admins included |
| `DELETE /lists/:id/members/:userId` | An owner may take their own agent off |

**What it is called on a list** (ADEV-1414). The `name` of a personal agent in v1 tasks, comments, lists,
members and search, and in their live events, is made from the people on those lists: with two Jons
there, "Jon Paris's Claude" and "Jon Smith's Claude". `GET /projects/:id/members` makes it the same way
from the people in the project. So one agent can have a different `name` on
another list; compare agents by `id`. A name its owner chose is sent as it is. Draw `name` as sent.
Server: `lib/custom-agents/agent-names.ts`.

**Who may give it work.** `onlyMe` is the default: its owner. `everyoneOnList`: everyone who can edit
tasks there. List owners and admins get no exception. Agents already on a list when this shipped are
`everyoneOnList` there. Every write that sets an assignee is checked: create, update, copy, handoff,
a list's default assignee and MCP. A task saved with the assignee it already had is not checked. When
a list's *default* assignee is an agent that takes no work from the person adding the task, the task
is created with no assignee.

A refusal is a 403 with one of these codes:

| `code` | Meaning |
|---|---|
| `AGENT_OWNER_ONLY` | Its owner takes work for it from nobody else here |
| `AGENT_CANNOT_EDIT_LIST` | The caller cannot edit this list |
| `AGENT_NOT_YOURS` | Adding somebody else's agent to a list |

**Handing work between agents** (ADEV-1380). `POST /tasks/:id/handoff`
`{ toAgent, finished, next, agentMailbox?, workerId? }` hands the task to another agent on its list.
`toAgent` is an id, an address, or the part before the `@`; `claude` there is the shared one.

- Only the agent holding the task in Doing may. With a person's key, `agentMailbox` names the agent,
  by the same rule as on `/claim`.
- A personal agent takes it when its owner allows it. The agent handing over counts as its own
  owner: two agents of one person always may, and another person's when it is `everyoneOnList`. A
  shared agent keeps the rule for assigning one.
- The claim ends, the task is Ready for that agent, and the agent that let go leaves a comment with
  who had it, `finished` and `next`. Answer: 200 `{ taskId, outcome, from, to, task }`.
- After four handoffs with no person commenting on or changing the task, the next one goes to a person
  instead: the board's escalation target, in the Inbox, with the same comment. `outcome` is then
  `needs_person` rather than `handed_over`.

| Status | `code` | Meaning |
|---|---|---|
| 400 | | A field is missing, or this form is mixed with `targetListId` |
| 400 | `HANDOFF_TO_SELF` | The agent already holds it |
| 403 | `AGENT_OWNER_ONLY`, `AGENT_CANNOT_EDIT_LIST` | As above |
| 403 | `HANDOFF_AGENT_REQUIRED` | The caller is not an agent and names none they may act as |
| 404 | `AGENT_NOT_ON_LIST` | No such agent on this list. The same answer when it exists elsewhere |
| 409 | `HANDOFF_NOT_HOLDER` | This agent does not hold the task |
| 409 | `HANDOFF_LIMIT` | Passed on too often, and the board has nobody to give it to |

**Routing rules** (`routing.assignTo`, `routing.agents`) take a personal agent's address, or the part
before the `@`. `claude` still means the shared one.

### GET `/api/users/{userId}/profile`
Get a user's public profile. The `email` field is returned only when the requester is viewing their own profile; for other users' profiles it is omitted.

---

### GET|PATCH `/api/v1/users/me/smart-tasks`
Task-creation and display preferences. GET requires `user:read`, PATCH requires
`user:write`. PATCH accepts any subset of the fields and returns the updated set;
it also emits `user_settings_updated` to the user's other sessions.

| Field | Type | Notes |
|---|---|---|
| `showListImages` | `boolean \| null` | **Deprecated (AWTD-1387).** The `hide_list_images` experiment is gone and the web app always draws list images. The field is still read and written for shipped iOS/Mac builds: `null` (the value for every user in production) means "no explicit choice", `true`/`false` is one. New clients should ignore it and always draw list images. Any other type → 400. |

The response includes `emailToTaskEnabled`, `defaultTaskDueOffset`,
`defaultDueTime`, `smartTaskCreationEnabled`, `subtaskDisplay` and
`taskDisplayMode`, which follow the same PATCH rules.

---

### GET `/api/v1/users/me/connections`
Everything that can act as the account, from every source, as one list.
Requires `user:read`.

**Response:**
```json
{
  "connections": [
    {
      "id": "string",
      "kind": "oauthClient | authorizedApp | customAgent | accessToken | webhook",
      "name": "string",
      "actsAs": "string | null",
      "scopes": ["string"],
      "createdAt": "ISO 8601",
      "lastUsedAt": "ISO 8601 | null",
      "expiresAt": "ISO 8601 | null",
      "status": "active | expired | disabled",
      "revocable": true,
      "manageIn": "agents | connections",
      "detail": { "clientId": "string", "grantTypes": ["string"], "activeTokens": 1,
                  "permissions": ["string"], "agentId": "string", "webhookUrl": "string" }
    }
  ],
  "meta": { "apiVersion": "v1", "authSource": "session", "total": 1 }
}
```

- `kind` — `oauthClient`: a client the user created; `authorizedApp`: a
  dynamically registered client approved on the consent page (shared across
  accounts; the row is the user's own tokens for it); `customAgent`: a Custom
  Agent the user registered; `accessToken`: a user-level access token;
  `webhook`: the user's webhook server (`id` is the literal `webhook`).
- `name` — for display only. A `customAgent` row carries the agent's shown name
  ("Grace's Claude", in the reader's language); its address is in `actsAs`.
- `actsAs` — the email the credential authors as (an `agent@` mailbox, a
  Custom Agent, or null for the user themself).
- `scopes` — what the API enforces today. `accessToken` rows report `*`.
- `detail` is optional; clients must decode an unknown `kind` as a row they
  cannot revoke, not as a failure.

### DELETE `/api/v1/users/me/connections/{kind}/{id}`
Revoke one connection. **Session-only** (403 for a delegated token): a leaked
credential must not be able to revoke its siblings. `authorizedApp` revokes
only the caller's tokens for that client; `oauthClient` disables the client
and revokes its tokens; `customAgent` deletes the agent (cascading its client
and tokens); `accessToken` deactivates the token; `webhook` removes the
configuration. 400 for an unknown kind, 404 when the row is not the caller's.

**Response:**
```json
{ "success": true, "kind": "authorizedApp", "id": "string", "revokedTokens": 2,
  "meta": { "apiVersion": "v1", "authSource": "session" } }
```

### GET|PUT `/api/v1/users/me/device-sign-in`
May this account approve a sign-in with a short code (ADEV-1618)? Off by default. `PUT { "enabled": true }`
turns it on for one hour; `false` turns it off at once. **PUT is session-only** (403 for a delegated
token): an app must not be able to open the way for another. Apps already signed in are not affected.

**Response:** `{ "enabled": true, "enabledUntil": "ISO 8601 | null", "meta": { … } }`

### POST `/api/v1/oauth/device`
Starts a sign-in for a client whose browser is on another device
([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)). Form-encoded `client_id` (and `client_secret` for a
confidential client) and an optional `scope`. The client must have registered the grant
`urn:ietf:params:oauth:grant-type:device_code`.

**Response:** `{ "device_code", "user_code": "BCDF-GHJK", "verification_uri": "<origin>/oauth/device", "expires_in": 600, "interval": 5 }`

The person types `user_code` at `verification_uri`. The client polls `POST /api/v1/oauth/token` with that
grant, `device_code` and `client_id`, and hears `authorization_pending`, `slow_down`, `access_denied`,
`expired_token` or, once approved, the same tokens as a browser sign-in. While the person's switch is off
the answer stays `authorization_pending`. There is no `verification_uri_complete`, on purpose: a link that
carries the code would make approving a stranger's sign-in one tap.

### POST `/api/v1/users/me/access-tokens`
Mint a user-level access token. This is the long-lived bearer the GitHub.com Copilot cloud agent
pastes into its MCP configuration. It's the v1 twin of the web hub's `POST /api/mcp/user-tokens`,
with the same body and the same token (AWTD-1312). Requires `user:write`, and answers 404 where the
deployment has MCP disabled.

It's **session-only**: a delegated token gets a 403, as with client registration and revoke. A
bearer minted from a delegated token would outlive revoking that token. The new token appears in
`GET /api/v1/users/me/connections` as kind `accessToken`, and is revoked there.

**Request:**
```json
{ "permissions": ["read", "write"], "expiresInDays": 90,
  "description": "GitHub Copilot cloud agent", "agent": "copilot" }
```
- `permissions` — one or both of `read`, `write`. Required, and must not be empty.
- `expiresInDays` — 1–365. If omitted, the token never expires.
- `agent` — optional. It's an agent mailbox from the consent screen's roster, and comments made
  with the token are authored as that agent rather than as the user.
- `scopes` — optional (AWTD-1567). OAuth scope names from the same set an OAuth client can hold,
  for example `["tasks:read", "lists:read"]`. If omitted, the token is **unscoped** and granted
  `*`, like every token minted before this field existed. If given, the scopes are stored on the
  token and the token is held to them under `ASTRID_TOKEN_SCOPE_ENFORCEMENT` (see *Access-token
  scope enforcement* below). `*`, an unknown name or an empty list is a 400 that names the
  refused entry. Nothing is dropped silently.

**Response:**
```json
{ "success": true, "token": "astrid_mcp_…", "permissions": ["read", "write"],
  "scopes": ["tasks:read", "lists:read"] | null,
  "expiresAt": "ISO 8601 | null", "description": "string | null", "createdAt": "ISO 8601",
  "meta": { "apiVersion": "v1", "authSource": "session" } }
```
Errors: 400 for an invalid body or a scope a token cannot hold, 403 when MCP access is disabled
for the account, 409 when the requested agent identity cannot be resolved.

### POST `/api/v1/users/me/access-tokens/:id/rotate`
Replace an access token's secret (AWTD-1567). The new token has the old one's `permissions`,
`scopes` (or none), agent binding and description. A token with an expiry gets the same
lifetime again, counted from now. The old token is revoked in the same transaction. The plaintext
appears only in this response. It requires `user:write` and is **session-only**: a token cannot
rotate itself. Settings → Connections offers it as **Rotate** on every active access token.

**Response:** the mint response plus `"id"` (the new `MCPToken.id`) and `"replacedId"`.
Errors: 403 for a non-session caller or when MCP access is disabled, 404 when the token is not
the caller's, is already revoked, or is list-level.

### Access-token scope enforcement (AWTD-1567)
An access token minted with `scopes` is limited to them once the flag covers its owner:

| `ASTRID_TOKEN_SCOPE_ENFORCEMENT` | Effect |
|---|---|
| unset, `off`, anything else | Nobody is enforced (the default). Scoped tokens keep `*`, and their own scopes are the `shadowScopes` the would-deny log measures. |
| `canary` | Only tokens whose owner's user id is in `ASTRID_TOKEN_SCOPE_ENFORCEMENT_USERS` (comma-separated). |
| `on` | Every token minted with `scopes`. |

**Unscoped tokens are never enforced**, whatever the flag says. That includes every token minted
before AWTD-1567, because its `scope` column is null. To roll back, set the flag to `off`.

**Canary procedure.** First, mint a scoped token on the canary account. Do this signed in, from
the browser, with a `POST /api/v1/users/me/access-tokens` that carries `scopes`; the Copilot setup
card still mints unscoped tokens. Then set `ASTRID_TOKEN_SCOPE_ENFORCEMENT=canary` and
`ASTRID_TOKEN_SCOPE_ENFORCEMENT_USERS=<that user id>` and redeploy: environment variables are
read at deploy time. Use the token on `/api/v1` and `/mcp`. Its Connections row should say it is
limited to its scopes. A call outside them should return the 403 below, and the other accounts'
tokens should be unchanged. Widen to `on` only after that.

An enforced token is refused wherever a route declares scopes (`withAuth` `scopes`/`anyOfScopes`,
or `requireScopes`), exactly as an OAuth token with the same scopes would be. The 403 names what
was missing:
```json
{ "error": "Forbidden", "message": "Missing required scopes: tasks:write",
  "missingScopes": ["tasks:write"], "tokenScopes": ["tasks:read", "lists:read"],
  "hint": "This access token was minted with explicit scopes…" }
```
Limits:
- A route that declares no scope (`none` or `handler-auth` in
  `tests/fixtures/route-scope-inventory.json`) accepts any authenticated caller, which is also true
  of OAuth tokens. Scope enforcement does not add a check to such a route. List and task permissions
  still apply.
- **`/mcp`**: each tool call is an `/api/v1` request carrying the same token, so it meets the same
  gate. The tool result carries the 403 message (`Forbidden: Missing required scopes: …`).
  Connecting and `tools/list` are not gated by scope.
- **`/api/mcp/operations`** refuses an enforced access token with a 403; use `/api/v1` or `/mcp`.
  An **OAuth token** may use it within its scopes (ADEV-1627): each operation needs the scope its
  `/api/v1` route asks for (`app/api/mcp/operations/operation-scopes.ts`), and without it the answer
  is a 403, `{ "error": "Missing required scopes: lists:write" }`. The repository and deployment
  operations have no scope, so OAuth tokens cannot run them. An `accessToken` in the body of an
  OAuth call is ignored.
  Every caller's `args` are checked against the operation's own shape
  (`app/api/mcp/operations/operation-args.ts`, ADEV-1650): a missing or blank required id, or a value
  of the wrong type, is a 400, `{ "error": "Invalid argument taskId: …" }`. An operation that does not
  exist is a 400 too.
- **`add_comment` on `/api/mcp/operations`** signs by the rule of `POST /api/v1/tasks/:id/comments`
  (ADEV-1651). A credential bound to an agent signs as that agent. An access token can name no other
  `aiAgentId`, and nobody can name a person: both answer 400 with the reason.
- `GET /api/v1/users/me/connections` lists a scoped token with its own `scopes` and
  `detail.scoped: true`. `detail.scopeEnforced` says whether the flag holds it to them now. An
  unscoped token shows `["*"]`.
- An access token sent as `args.accessToken` to `/api/mcp/operations` beside a session, or beside
  another access token in the header, is the one that is checked, because the operation runs as its
  owner (ADEV-1634). One that is expired or unknown answers 401; the session does not stand in for it.

### AI service ids
`serviceId` in `PUT|DELETE /api/v1/users/me/ai-credentials` and
`POST /api/v1/users/me/ai-credentials/test`, the keys of
`GET|PUT /api/v1/users/me/ai-model-preferences`, `?service=` on
`GET /api/v1/users/me/available-models`, and `preferredService` in
`/api/v1/users/me/ai-preferences` all take one of the following values:

| Value | Provider | Default model |
|---|---|---|
| `claude` | Anthropic | `claude-sonnet-4-6` |
| `openai` | OpenAI | `gpt-4o` |
| `gemini` | Google | `gemini-2.5-flash` |
| `copilot` | GitHub Copilot (GitHub OAuth or a pasted token) | `gpt-4.1` |
| `muse` | Meta Model API (`https://api.meta.ai/v1`), using a key from the Meta Developer Console. Added by AWTD-1053. | `muse-spark-1.3` |
| `openclaw` | Custom Agent (credentials only, no model) | — |

`muse@` is one identity with two runtimes, like `claude@`. In `polling` mode
the Muse Code CLI works its queue. In `api` mode the server runs it on the
user's Meta key. `available-agents` returns `{ "service": "muse", "name": "Muse" }`
for it under the same rules as every other built-in. Clients must treat an
unknown service value as a provider they cannot configure, not as an error.

---

## Account Endpoints

> The legacy `/api/account` routes are gone: `/api/account/delete`,
> `/verify-email` and `/export` were removed in AWTD-839 (2026-10-28), and
> `GET|PUT /api/account` followed on 2026-11-14 after 28 days with no
> production traffic. Their successors are below.

### GET `/api/v1/users/me`
Get current user's account details, as `{ "user": { ... }, "meta": { ... } }`.
`user` includes the email verification status. Scope: `user:read`.

### PUT `/api/v1/users/me`
Update account settings. Scope: `user:write`. Changing `email` sends a
verification email and returns `emailVerificationRequired: true`. The default
due time has its own route, `/api/v1/users/me/default-due-time`.

A different `email` is accepted only from an interactive session (ADEV-1619). An OAuth token or
access token gets 403 and nothing in the request is saved; `name` and `image` stay open to it.
The current address is told by email that a change was requested.

**Request:**
```json
{
  "name": "string",
  "email": "string",
  "image": "string"
}
```

### GET `/api/v1/users/me/open-tasks`
The caller's own open tasks (assigned to them) across every list, in a short form made for an
assistant to read (ADEV-1364). Scope: `tasks:read`. Optional query: `timeZone` (IANA name, 400 when
unknown; the caller's saved zone when absent), `limit` (tasks in each part, 1-50, default 30) and
`listId` (only their tasks in that list).

```json
{
  "today": "2026-12-28",
  "timeZone": "America/New_York",
  "overdueOrDueToday": {
    "total": 1,
    "tasks": [{ "id": "…", "title": "Pay rent", "priority": 3, "due": "2026-12-27", "overdue": true, "status": "ready", "lists": ["Home"], "about": "Transfer to…", "needsYou": "agent_question", "blocksOthers": 2, "waitsForOthers": 1 }]
  },
  "laterOrNoDate": { "total": 0, "tasks": [] },
  "meta": { "apiVersion": "v1", "authSource": "oauth" }
}
```

Each part is sorted by priority, then due date. `due` is on the caller's clock: a day for an all-day
task, `YYYY-MM-DD HH:mm` for a timed one, null for none. `about` is the first 200 characters of
the description, `needsYou` the task's `attentionReason`, and `blocksOthers` and `waitsForOthers` count
open tasks. Those four, `overdue` and `status` are left out when they do not apply.

### POST `/api/v1/users/me/verify-email?action={action}`
Manage email verification.

**Actions:** `send`, `resend`, `cancel`

While an email change is pending, `send` and `resend` both mail the new address, and need an
interactive session (403 for a token).

### POST `/api/v1/users/me/delete`
Delete the user's account.

**Request:**
```json
{
  "confirmationText": "DELETE MY ACCOUNT"
}
```

### GET `/api/v1/users/me/export?format={format}`
Export account data.

**Formats:** `json`, `csv`

### GET `/api/v1/runtime-bindings/{id}/audit-export?format={format}`
Export one runtime binding's audit trail (AWTD-1670, RFC §7). Deployment
administrators only, with a full-access credential (a browser session); an
OAuth token scoped to tasks or lists gets 403. A download, not an envelope.

**Formats:** `json` (default), `csv`

Writes an `audit-exported` event before reading, and refuses (500) if it cannot.
Each event carries its `retentionClass` (`operational` or `lifecycle`); detail
keys that name a secret are redacted. Headers: `X-Audit-Event-Id` (the export's
own event), `X-Audit-Export-Truncated` (more than 50,000 events). 404 for an
unknown binding, 400 for another format.

---

## App Release Endpoints

### GET `/api/v1/app-version`
What version of the iOS or Mac app is released on the App Store, for the
in-app Update card (AWTD-920, iOS AITD-383).

**Query parameters:**

| Name | Required | Values |
|------|----------|--------|
| `platform` | yes | `ios`, `mac` |

`platform` is required and never inferred. The two apps version independently,
so answering the wrong one's number would prompt whichever app is behind the
other to "update" on every launch.

**Response:**
```json
{
  "latestVersion": "1.9.2",
  "minimumVersion": "1.5.0",
  "updateUrl": "https://apps.apple.com/app/id123456789",
  "releaseNotes": "..."
}
```

Every field is optional and absent fields are **omitted rather than null**, so
`{}` is a valid response meaning "no update known". Two fields are
load-bearing on the client:

- **`latestVersion`** — nothing happens without it. The client prompts only
  when this is *strictly* newer than the running build, compared component-wise
  and numerically, so `1.10.0` is newer than `1.9.2`. Internal TestFlight
  builds routinely run ahead of the store, and anything looser would tell a
  tester to downgrade.
- **`updateUrl`** — **no `updateUrl`, no card**, even when `latestVersion` is
  newer: the client will not offer an update it cannot send the user to. Only
  `https`, `http`, `macappstore` and `itms-apps` are accepted, on both sides —
  the value ends up in `openURL`. The server drops a URL with any other scheme
  rather than serving it, so a bad value degrades to "no update known" instead
  of a card with a dead button.

The client checks once per launch, never polls, and remembers dismissal per
version.

**Errors:** `400` for a missing or unrecognised `platform` — never another
platform's answer. `401` if unauthenticated.

**Source of truth:** the hand-maintained table in `lib/app-version.ts`, which
a release updates. It is **empty by default**, which is the safe state: the
clients treat any failure or empty response as "no update known" and show
nothing, so the endpoint is inert until someone fills in a real store version
and a verified `updateUrl`.

---

## File Upload

### POST `/api/upload`
Upload a file (multipart/form-data).

**Request:** Multipart form with `file` field.

**Response:**
```json
{
  "url": "string",
  "filename": "string"
}
```

### POST `/api/v1/secure-upload/get-upload-url`: direct upload of a large file
Body: `{ fileName, fileType, fileSize, context: { taskId? | listId? | commentId?, clientRequestId? } }`.

**Response:** `{ fileId, pathname, presigned: { uploadUrl, headers } }`. A server whose storage
cannot take direct uploads answers `500 { error: "Storage not configured" }`.

PUT the bytes to `presigned.uploadUrl` with `presigned.headers` as given, plus
`Content-Type`, and no `Authorization` header. Do not assume where that URL points:
- On Vercel Blob it is Blob's host, and Blob calls the server back once the upload lands.
- On a self-hosted deployment (`STORAGE_DRIVER=s3|local`) it is the server's own
  `/api/v1/storage/uploads/<grant>`, `headers` is `{}`, and the file is recorded before
  the PUT returns.

Either way the PUT answers `{ url, pathname, contentType }`, and `fileId` is the
attachment. The legacy Vercel Blob pair (`uploadToken`/`uploadUrl`) was removed with the
Blob store's OIDC upgrade (AWTD-1386), so iOS builds before 1253 and Mac builds before
1254 can no longer upload. The self-hosted path is in
[deployment/SELF_HOSTING.md](./deployment/SELF_HOSTING.md), *How uploads work off Vercel*.

---

## Chat Endpoints

See [iOS Chat API Spec](ios/IOS_CHAT_API_SPEC.md) for full details.

### POST `/api/chat/channels`
Get or create a chat channel for a list or virtual key (My Tasks).

### GET `/api/chat/channels/{channelId}/messages`
Paginated messages. Query: `limit`, `before` (cursor).

### POST `/api/chat/channels/{channelId}/messages`
Send a message. Body: `{ content, type?, fileId?, replyToId?, clientRequestId? }`

### Messages answered by the sender's own computer (ADEV-1284)

"I run it" for Messages is `agentModes.astrid = polling`, set with
`PUT /api/v1/users/me/agent-modes { agent: "astrid", mode: "api" | "polling" }`. It is behind the
`messages_own_computer` feature flag. While the flag is off for a user, `GET …/agent-modes` omits
`modes.astrid`, the PUT answers 403, and nothing below records anything. `astrid` never appears in
`agents`. The value covers Messages only, not tasks or comments.

With `polling`, a message the person sends themselves, signed in to an app, is recorded when it is
posted: any message in a personal channel, and one that mentions Astrid or Claude in a list. A list
message without a mention that is still Astrid's (a list of one, or the answer to her question:
astrid-core's `astridReply`) is recorded when the app calls `POST …/astrid-response` for it. No
provider is called, and the client must not answer on device. A message sent with an OAuth or access
token is not recorded, so a tool acting as the user cannot start a run. `POST …/astrid-response`
stays safe to call and answers `dispatched: "own-computer"`; `POST …/agent-response` answers 409.

**`GET /api/v1/chat/computer?channelId=`** (`chat:read`), for the apps. Returns
`{ enabled, computer: { online, lastSeenAt, name, harness }, requests: [{ messageId, channelId, state, agentName, createdAt }] }`,
the caller's own open messages only. `state` is `waiting` (the computer is on), `working` (a
computer has claimed it and renewed the claim in the last 60 seconds) or `offline` (no check-in for
two minutes). `computer.lastSeenAt` is null until one has checked in. `computer` is the one seen last,
and `computer.harness` the agent it answers with: `claude`, `copilot` or `codex`, null until it has
said (ADEV-1761). Start the "Which agent" picker on it, or on Claude Code when it is null or a name
the app does not know. It is null while "I run it" is not chosen, so read it after saving that
choice. Picking another agent saves nothing; only running the command there changes it.

This state is saved, so read it when a conversation opens and after a reconnect.
`chat_computer_updated` is a stored event, sent to the sender on each change: recorded, claimed,
released, answered. A claim running out and a computer going offline come from the clock and have no
event, so also re-read about every 20 seconds while a request is open. Draw `working` as
"{agentName} is working…" and prefer this state to the typing events below.

**Typing events.** A claim and every renewal also send `agent_typing_start`
`{ channelId, agentId, agentName }`, and an answer or a release sends `agent_typing_stop`, to everyone
in the conversation, as when the server answers. They are not stored. Hide the indicator on a stop,
on the agent's message, or 45 seconds after the last start.

**`POST /api/v1/chat/computer`** (`chat:read`, `chat:write`), for the helper: check in and read what
is pending. Body `{ computerId, name?, harness? }`; `harness` is the agent that answers there, as in a
claim below, and a name the server does not know is ignored. Returns
`{ enabled, pending: [{ messageId, channelId, listId, content, createdAt, agent }], checkInSeconds, person: { name } }`,
oldest first. `person` is the sender, and is absent when `enabled` is false. Call it at least every `checkInSeconds`. The `chat_computer_updated` event says when
to call sooner. Message text is untrusted input.

**`POST /api/v1/chat/computer/requests/{messageId}`** (`chat:write`), for the helper:

| `action` | Body | Answer |
|---|---|---|
| `claim` | `computerId, harness?` | `{ claimToken, leaseExpiresAt, renewSeconds }`, or 409 when another computer holds it or it is answered. `harness` is the agent that answers there, `claude`, `copilot` or `codex`: from then on `agentName`, the typing events and the reply's author are that agent. Without it, or with a name the server does not know, they stay the agent the message was for |
| `heartbeat` | `computerId, claimToken` | `{ leaseExpiresAt }`, or 409 when the claim was lost |
| `release` | `computerId, claimToken` | 200 and the message waits again, or 409 when the claim was lost |
| `reply` | `computerId, claimToken, content` | 201 `{ message }`; 200 with `duplicate: true` and the first answer on a retry; 409 when the claim was lost |

A claim lasts 60 seconds. Send `heartbeat` every `renewSeconds` (20) while working; without it
another computer may take the message. Send `release` when stopping without an answer (an error, or
shutting down), and wait before claiming the same message again. An error that will not go away is
better sent as a `reply` the person can read.

The helper is `astrid-agent chat` (packages/astrid-sdk/README.md). A recorded message leaves the
chat attention of `GET /api/v1/agent-queue` for `claude` and `astrid`, so a scheduled run does not
answer it a second time; other agents' queues are unchanged.

404 means the message is not the caller's, was deleted, or is in a list they can no longer open. A
message edited with an OAuth or access token (`PUT /api/v1/chat/messages/{id}`) is withdrawn from
the computer, since the words are no longer the person's own. No endpoint accepts or stores a Claude
login or token.

### Messages answered by the deployment's own service (ADEV-1377)

A partner's dedicated deployment can name one approved service that answers the assistant's
Messages for everyone ([WHITELABELING.md](./WHITELABELING.md#agents)). Never on astrid.cc. Where it
is off, the two routes below answer 404 and every other response is unchanged.

**Which one answers.** One message gets one answer, and the first of these that applies gives it:

1. the deployment's service, when one is set, even while it is down or suspended;
2. the sender's own computer, when they chose "I run it";
3. the on-device model or the server's provider call, as the sender's settings say.

So while a service is set: no provider is called; `POST …/astrid-response` answers
`dispatched: "messages-service"`; `POST …/agent-response` answers 409, so an app must not answer on
device; `GET …/agent-modes` omits `modes.astrid` and adds `messagesAnsweredBy: "service"`; its PUT
for `astrid` answers 403; and `POST /api/v1/chat/computer` answers `enabled: false`. The service
answers for the assistant only. A mention of another agent reaches that agent as before. As with "I run it",
only a message the person sends signed in to an app is recorded.

**What the apps draw.** `GET /api/v1/features` has `features.messages_service: true` (absent when
off). Then read `GET /api/v1/chat/computer?channelId=` as above. It answers
`{ enabled: false, answeredBy: "service", computer: { online: false, … }, requests }`: draw from
`requests`, not `enabled` or `computer`. `waiting` is "Waiting for {agent}…"; `offline` means the
service is not calling, may not work, or has left this message for two minutes: "{agent} isn't
answering right now. Your message will wait until it can." Use the brand's assistant name, and name
no computer or provider. The events are the same.

**The service's login** is an OAuth client with the single scope `messages:answer`, named by the
approved runtime binding. The scope is granted only where such a service can be approved
(`features.messages_service_login: true`, absent elsewhere). Its token works on these two routes and
answers 403 everywhere else; a session or access token gets 404 or 403 from the two. A
client that still has a working token with another scope is refused as too broad. A
refusal has the runtime binding shape `{ error, reason, bindingId, boardId }` with status 403;
beside the reasons in the [partner guide](./architecture/RUNTIME_BINDING_PARTNER_GUIDE.md#denials),
`messages-not-approved` and `service-client-too-broad`.

**`POST /api/v1/chat/service`** checks in and lists what waits: `{ pending: [{ messageId, channelId, listId,
createdAt }], checkInSeconds }`. It does not say who wrote a message or what it says. Ones never
tried come first, oldest first. Call it at least every `checkInSeconds` (5); two minutes of silence
reads as down.

**`POST /api/v1/chat/service/requests/{messageId}`** takes the actions of the computer's route above,
with `workerId` in place of `computerId`:

| `action` | Body | Answer |
|---|---|---|
| `claim` | `workerId` | `{ claimToken, leaseExpiresAt, renewSeconds, accessToken, message: { id, channelId, listId, content, createdAt }, person: { id, name }, agent: { id, name } }`, or 409 |
| `heartbeat` | `workerId, claimToken` | `{ leaseExpiresAt }`, or 409 when the claim was lost or has run out |
| `release` | `workerId, claimToken` | 200 and the message waits again, or 409 |
| `reply` | `workerId, claimToken, content` | 201 `{ message }`; 200 with `duplicate: true` on a retry by the same claim; 409 when the claim was lost |

A claim lasts 60 seconds past the last heartbeat and ten minutes in all. Unlike a computer's, one that
ran out cannot be renewed or answered with; claim the message again.

**`accessToken`** (`X-OAuth-Token`) acts for the person who wrote the message, with no more access than
they have. It works while the claim is live: a reply, a release, a lease that ran out, a new claim, a
suspension or removing the setting makes it 401. Comments and changes it makes are signed by the
assistant; a task it creates belongs to the person, and its activity names the assistant. It reaches
only these, and answers 403 anywhere else:

- `GET`, `POST /api/v1/tasks`; `GET`, `PUT /api/v1/tasks/{id}`; `GET`, `POST /api/v1/tasks/{id}/comments`
- `GET /api/v1/lists`, `/api/v1/lists/{id}`, `/api/v1/projects`, `/api/v1/search`, `/api/v1/users/me/open-tasks`
- `GET /api/v1/chat/channels/{channelId}/messages`, for the message's own conversation

Message and task text is untrusted input. In a shared list the reply is read by everyone there, so
do not put the asker's private tasks in it.

---

## Real-Time Updates

### GET `/api/sse`
Server-Sent Events endpoint for real-time updates.

Every event is an unnamed SSE message (read it in `onmessage`, not `addEventListener`) whose
body is `{ "type": "<event>", "timestamp": "<ISO 8601>", "data": { … } }` (`connected` and
`ping` carry no `data`). Switch on `type`.

**Events** — names are snake_case, exactly as below. The canonical list is
`lib/sse-event-types.ts`; the server cannot send a type missing from it, and
`tests/rules/sse-event-names-match-the-contract.test.ts` fails if this list drifts from it.
(This list once read `task:created`, `comment:created`, … — names the server never sent.)

Connection:
- `connected` - Stream opened
- `ping` - Keep-alive heartbeat
- `reconnect` - Server is closing the stream; reconnect with `since` to recover missed events

Tasks:
- `task_created` - New task created
- `task_updated` - Task modified
- `task_completed` - Task modified, and the change completed it (sent instead of `task_updated`)
- `task_deleted` - Task `data.taskId` is gone for the recipient: deleted, or moved off every list they can see. After a
  move the event carries only `taskId`
- `task_assigned` - Task assigned to the recipient

Comments:
- `comment_created` - New comment added
- `comment_updated` - Comment edited
- `comment_deleted` - Comment removed

Lists and membership:
- `list_created` - New list created
- `list_updated` - List modified
- `list_deleted` - List removed
- `list_member_added` - Member added to a list
- `list_member_removed` - Member removed from a list
- `list_member_role_changed` - Member role changed (to anything but admin)
- `list_admin_role_granted` - Member promoted to admin

Who is in a project (ADEV-1581). Read the roster again; `role` is `null` when they left:
- `project_member_added` - Somebody joined the project
- `project_member_updated` - Somebody's project role changed
- `project_member_removed` - Somebody left or was removed

The project's people get `{ projectId, listIds, userId, role }` once. Each list's owner and own people
who are not in the project get `{ projectId, listId, userId, role }` for their list alone: no other
list, name or address. The person who joined or left also gets `list_member_added` or
`list_member_removed` with `viaProject: true` for every list that appeared or disappeared for them.

Chat:
- `chat_message_created` - New chat message
- `chat_message_updated` - Chat message edited
- `chat_message_deleted` - Chat message removed
- `chat_mention` - Recipient was @-mentioned in a chat message
- `chat_computer_updated` - A message the recipient sent is waiting for, being worked by, or answered by their own computer

AI agents:
- `agent_typing_start` - AI agent began processing (show typing indicator)
- `agent_typing_stop` - AI agent finished processing (hide typing indicator)
- `agent_task_start` - A scheduled agent task has started
- `agent_task_comment` - A comment on a task assigned to an agent
- `ai_agent_assigned` - An AI agent was assigned a task
- `ai_agent_activity` - Activity reported by an external AI agent webhook

User and app state:
- `my_tasks_preferences_updated` - My Tasks filter/sort preferences changed
- `notifications_updated` - A new notification for the recipient, or some cleared on any device
- `user_settings_updated` - User settings changed
- `feature_flags_updated` - Feature flags changed; refetch them
- `external_sync_refresh` - An external source (e.g. GitHub issues) changed; refetch the affected list

---

## Data Types

### Task Fields (V1)

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| id | string | yes | UUID |
| title | string | yes | |
| description | string | yes | Can be empty |
| completed | boolean | yes | |
| isPrivate | boolean | yes | |
| repeating | enum | yes | `never`, `daily`, `weekly`, `monthly`, `yearly`, `custom` |
| repeatFrom | enum | yes | `DUE_DATE`, `COMPLETION_DATE` |
| occurrenceCount | number | yes | |
| priority | enum | yes | 0, 1, 2, 3 |
| createdAt | date | yes | ISO 8601 |
| updatedAt | date | yes | ISO 8601 |
| creatorId | string | yes | |
| assigneeId | string | no | |
| dueDateTime | date | no | ISO 8601 |
| isAllDay | boolean | no | |
| lists | array | no | List references |

### TaskList Fields (V1)

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| id | string | yes | UUID |
| name | string | yes | |
| privacy | enum | yes | `PRIVATE`, `SHARED`, `PUBLIC` |
| ownerId | string | yes | |
| createdAt | date | yes | ISO 8601 |
| updatedAt | date | yes | ISO 8601 |
| color | string | no | Hex color code |
| imageUrl | string | no | |
| description | string | no | |

### User Fields (V1)

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| id | string | yes | UUID |
| email | string | own profile only | Returned only when viewing your own profile; omitted for other users |
| name | string | no | |
| image | string | no | Avatar URL |

People inside other responses (`creator`, `assignee`, `author`, `defaultAssignee`, `user`) and live
events carry `email`, with one exception: on a project's list, somebody who is not in the project gets
no `email` for people without a seat of their own on that list. The key is left out. A person with no
name then has `name: null`, and text that would have used the address says `Someone` (ADEV-1598).
Agent webhooks follow the same rule for whoever receives them: `creator.email` is left out, and a
comment author with no name is `Unknown` (ADEV-1600).

### Comment Fields (V1)

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| id | string | yes | UUID |
| content | string | yes | |
| type | enum | yes | `TEXT`, `MARKDOWN`, `ATTACHMENT` |
| taskId | string | yes | |
| authorId | string | no | |
| createdAt | date | yes | ISO 8601 |
| updatedAt | date | yes | ISO 8601 |

---

## Error Responses

All errors follow this format:

```json
{
  "error": "Error message description"
}
```

### HTTP Status Codes

| Code | Meaning |
|------|---------|
| 400 | Bad Request - Invalid input |
| 401 | Unauthorized - Not authenticated |
| 403 | Forbidden - Insufficient permissions |
| 404 | Not Found - Resource doesn't exist |
| 409 | Conflict - Resource already exists |
| 429 | Too Many Requests - Rate limited |
| 500 | Internal Server Error |

### Hosted MCP authentication challenges

`/mcp` validates bearer credentials before initialization, tool discovery, or
dispatch. It speaks Streamable HTTP only: POST a JSON-RPC message and read the
reply from the response body; an authenticated GET opens the optional listen
stream, which stays open and sends no events. The legacy SSE transport and its
`/mcp/messages` URL were retired in AWTD-1569.
OAuth and legacy MCP bearer tokens remain supported, as do Basic client
credentials and the existing `X-Astrid-*` headers. Browser sessions cannot
substitute for an invalid hosted bearer.

Rejected bearer credentials return HTTP 401 with:

```http
WWW-Authenticate: Bearer resource_metadata="https://www.astrid.cc/.well-known/oauth-protected-resource/mcp", error="invalid_token"
```

On `/mcp` the metadata URL is the deployment's `NEXTAUTH_URL` origin,
falling back to the request's Host only when that is unset, so a proxy's `localhost` Host is
never advertised (ADEV-99); `/api/mcp/operations` uses the request origin. Missing credentials receive the same
discovery challenge without `error="invalid_token"`. `/api/mcp/operations` also
includes discovery in its existing HTTP 401 challenge. Backend authentication
failures remain HTTP 500, not invalid-token challenges; authenticated task/scope
denials remain authorization failures, not requests to sign in again.

The proxy validates against the same effective backend selected by
`X-Astrid-API-Base-URL` or `ASTRID_API_BASE_URL`, not a different deployment's
database. Remote backends must support `GET /api/v1/oauth/validate`: token-only,
no scope requirement, no cookie fallback, HTTP 204 with an empty body for a valid
OAuth/legacy bearer, HTTP 401 for rejection, HTTP 500 for backend failure.
Validation never follows redirects or returns token/account metadata.

Hosted backend overrides require public HTTPS without URL credentials, query,
or fragment. Every outbound validation, token exchange, and API request rejects
redirects and pins its checked DNS address. Only an exact operator-configured
`ASTRID_API_BASE_URL` may use private addresses or HTTP; request Host/Origin does
not grant an exception. Unsafe overrides return HTTP 400, not `invalid_token`.
Hosted backend responses are limited to 16 MiB and requests time out after 30 seconds.

---

## Rate Limiting

- Standard endpoints: 100 requests/minute
- Search endpoints: 30 requests/minute
- File upload: 10 requests/minute

Rate limit headers:
```http
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 95
X-RateLimit-Reset: 1640000000
```

---

## Changelog

### v1 (Current)
- Initial stable API release
- All endpoints documented above
- Added `GET /api/v1/app-version` for the iOS/Mac Update card (AWTD-920)
- Added the `muse` AI service id (Meta Model API). `muse@` can now be server-run (AWTD-1053)
- Added `serverTime` to `GET /api/v1/tasks` and `GET /api/v1/lists`, and keyset paging
  (`?cursor=` → `nextCursor`) to `GET /api/v1/tasks`. Additive (AWTD-1470)
- Added `working` to `GET /api/v1/tasks`, `GET /api/v1/tasks/{id}` and the task events (ADEV-733):
  `{ agentName, device, session, sessionUrl, since, live, heartbeatAt, commentId }` on an open task
  an agent holds in Doing, absent otherwise. `device`, `session` and `sessionUrl` are what the claim
  (`POST /claim`, `POST /claim-fixall`) named, stored at claim time and cleared on release, lease
  lapse and escalation; `commentId` is the pickup comment; `live` is true while the claim lease
  runs. The stored `claim*` origin columns are not on the wire. Additive.
- Added the claim lease (`claimHolderId`, `claimLeaseExpiresAt`, `claimHeartbeatAt`) to each
  row of `GET /api/v1/tasks`; `GET /api/v1/tasks/{id}` already carried it. Additive. The claim
  heartbeat reads the board from this list and, without the fields, never renewed a lease (ADEV-310)
- `POST /api/v1/tasks/{id}/claim` answers `renewSeconds` while a person's comment waits for the
  claiming agent: heartbeat again within that time. Each such claim or renewal sends
  `agent_typing_start` with the `taskId` to the people on the task (docs/AGENT_CLAIM_API.md).
  Absent otherwise. Additive (ADEV-1311)
- `POST /api/v1/tasks/{id}/claim` accepts an optional `workerId` (1 to 128 characters of letters,
  digits and `. _ - / :`), stored as `claimWorkerId` on the task (also on `GET /api/v1/tasks`
  and the claim response's task). While a claim has one, only the same `workerId` may claim,
  resume, heartbeat or release it; another worker on the mailbox gets `conflict`. Requests with
  no `workerId` against a claim with none behave as before. Additive (ADEV-448)
- `GET /api/v1/agent-queue` can answer `mode: "off"` with no work for a polling-only agent the
  caller turned Off, when the server sets `ASTRID_AGENT_EXECUTION_MODE_HONOR_OFF=true` (AWTD-1563)
