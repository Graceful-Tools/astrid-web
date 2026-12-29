# Project Status Boards

## Goal

Add an optional project layer that lets teams and agents work through a simple board without turning Astrid into a heavyweight issue tracker.

The core model is:

```text
Project = shared context for related lists, members, and statuses.
Lists   = regular task membership. A task can be in many lists.
Status  = a FIELD on the task (`Task.statusRole`), not a list membership.
Inbox   = a project task with no status assigned (statusRole = null).
Done    = Astrid's existing completed task state.
```

> **Status stopped being a list membership on 2026-08-02 (AWTD-562).** It is
> now `Task.statusRole`. Everything below describing status as "special list
> membership" is the old model, kept because iOS still resolves columns that
> way during the transition — see *Status is a state, not a list* below for
> what is true today.

Inbox and Done are **virtual** columns derived from task state. They are not real lists — no membership row exists for them, so a task is never "in" Inbox or Done at the storage layer.

## Status is a state, not a list (current model)

`Task.statusRole` holds `ready | doing | waiting | <a project's custom role>`.
Null means Inbox; Done is derived from `completed`. Neither is ever stored.

Why the change, since this is the third shape this has taken: status-as-list
could not satisfy two requirements at once.

1. **One Ready/Doing/Waiting per user** — or every list picker fills with
   duplicates.
2. **Shared boards agree on a card's column** — or two members silently see
   the same card in different columns.

A per-user list satisfies (1) and breaks (2): the list is PRIVATE and owned by
one person, so a second member resolves nothing and the card drops to Inbox. A
per-project list satisfies (2) and breaks (1) — and shipped twice, in the first
board release and again on 2026-08-01, each time producing three more lists per
board. Granting cross-access satisfies both and leaks: the other member could
enumerate every task in that list, including from boards they are not on.

As a field on the shared task both hold. `taskColumnId` takes **no viewer
argument** — there is nothing viewer-specific left to disagree about — and "at
most one status per task" is true by construction rather than enforced by a
normalizer and repaired by a migration.

**Columns are derived, never stored.** The defaults are code constants
(`DEFAULT_STATES` in `lib/task-status.ts`); a project's custom states are config
(`Project.customStates`), a Project-Mode-only feature. A custom state may not
shadow a default role, because two columns with the same id is exactly the
duplication class this removed.

**A status the board cannot render falls back to Inbox.** Board columns are
keyed by list id during the transition, so an unmatched role would otherwise
match no column and the card would vanish from the board while still existing
in the list view. Showing a card in the wrong column is recoverable; losing it
is not.

### Transition state (why the old model is still described below)

Status lists still exist and are still written. iOS resolves board columns from
them, so removing them would break the phone. Web reads `statusRole` and writes
both — dual-write, not dual-truth. The lists go once iOS reads the field.

---

## Default Statuses (legacy model — see above)

Status lists are **per-user globals**, not per-project. Each user has exactly
one Ready / Doing / Waiting set (`projectId = null`, `listType = "status"`),
shared across every project board they own. Enabling a board does **not** seed
new status lists — it get-or-creates the user's global set if missing
(`ensureUserStatusLists` in `lib/projects-service.ts`). A project's board is the
intersection of that project's domain tasks with these global statuses.

| Status | Default subtitle |
| --- | --- |
| Ready | Time to get to work! |
| Doing | Active work in progress! |
| Waiting | Paused until the circumstances are right. |

The virtual columns:

| Column | Default subtitle |
| --- | --- |
| Inbox | Move them to "Ready" when they are... ready! |
| Done | Complete — congrats! |

(Web labels the Inbox column "Ideas/Inbox" in English, `board.status.inbox`.)

These are defaults, not a rigid methodology. Project owners can rename and reorder statuses or add custom non-Done statuses. Inbox and Done are always present as the first and last columns and cannot be removed or renamed.

## Membership Rules

Regular lists are additive:

```text
Task: Fix repeating rollover
Lists: Astrid iOS To-do, Bugs
```

A task carries at most one status globally (statuses are per-user, not
per-project), and the statuses are mutually exclusive:

```text
Status: Ready
```

Moving the task from Ready to Doing removes Ready and adds Doing. Regular lists stay attached.

```text
Before: Astrid iOS To-do + Bugs + Ready
After:  Astrid iOS To-do + Bugs + Doing
```

## Inbox and Done Derivation

Inbox and Done are derived from the task's state, not stored as memberships.

```text
Inbox  = completed = false AND no project-status list is attached
Done   = completed = true
Status = completed = false AND exactly one project-status list is attached
```

Invariants enforced by the API:

```text
completed = true  =>  no project-status list memberships
status set        =>  completed = false
```

Moving a task to the Done column sets `completed = true` and strips any status. Moving a task out of Done (to Inbox or any status) sets `completed = false`. Moving a task to the Inbox column strips its status without changing other list memberships.

## Project Views

A project can contain domain lists and status lists.

```text
Project: Astrid Development

Lists
- Astrid iOS To-do
- Astrid Web To-do
- Astrid Biz To-do

Statuses
- Ready
- Doing
- Waiting
```

This supports:

- View all iOS tasks.
- View all Ready tasks across Astrid Development.
- View all iOS tasks that are Ready.
- Use a board with Inbox / Ready / Doing / Waiting / Done columns across the whole project or a selected domain list.

## Board Behavior

Board columns, in order:

1. **Inbox** (virtual) — project-domain tasks with no status and `completed = false`.
2. **Ready, Doing, Waiting** (real status lists) — and any custom non-Done statuses.
3. **Done** (virtual) — project-domain tasks with `completed = true`.

Dragging a card:

- **To a status column**: keep regular list memberships, replace any existing status with the target, ensure `completed = false`.
- **To Inbox**: keep regular list memberships, strip every status from this project, ensure `completed = false`.
- **To Done**: keep regular list memberships, strip every status from this project, set `completed = true`.

The board is editable:

- Rename status lists.
- Reorder status lists.
- Update status descriptions.
- Add custom non-Done statuses.

Inbox and Done are fixed: they cannot be renamed, reordered, or removed.

## Enabling and Disabling

A list with no project shows a **Create Board** action in its admin settings. Clicking it creates a project for the list and seeds the three default status lists. Multiple regular lists can later be attached to the same project.

A list connected to a board shows a **Disable Board** action. Disabling removes the project and its status lists. Domain lists are detached from the project (their tasks stay), and any task currently in a status loses that status. Completed tasks remain completed.

## Permissions

Project members should be inherited by project lists and statuses. The first web implementation can keep existing list membership checks and physically attach members to lists. The longer-term model should resolve access through project membership when `projectId` is present.

## Agent Rules

Agents should use the same human-readable buckets:

- New uncertain work stays in Inbox (no status assigned).
- Clear work ready to pick up goes to Ready.
- Active work goes to Doing.
- Work waiting on **a date or another task** goes to Waiting — and only that (Jon, 2026-11-12; canonical in astrid-core's Waiting rules). The move needs a future `dueDateTime` or a blocker (`waitOnTaskId`), else the server answers 422 `WAITING_NEEDS_CONDITION`; entering Waiting unassigns the task unless `keepAssignee: true`. It wakes to Ready by itself when the date comes and its blockers are done.
- Work waiting on **a person** (an answer, a review) goes to Inbox, assigned to that person — not Waiting.
- Finished agent work awaiting its production deploy stays in Doing. A board may add the optional **Testing** preset column ("Deploying, in canary, or in an experiment.") from Manage statuses.
- Finished work goes to Done by using the existing completion path.

Agents must not create a task that is `completed = true` while still attached to a status list, and must not attach a task to more than one status list (statuses are a single per-user global concept).

## Shipping Status (2026-05-10)

### Shipped
- `Project` / `ProjectMember` tables; `TaskList.projectId`, `listType`, `statusRole`, `statusOrder`, `statusDescription`, `statusCompleted` columns. Migration `20260510000000_add_project_status_boards`.
- `POST /api/projects` (create + seed Ready / Doing / Waiting), `GET /api/projects`, `DELETE /api/projects/[id]` (detach domain lists then cascade-delete the project and its status lists).
- "Create Board" / "Disable Board" actions in list admin settings.
- Board view in the task manager: virtual Inbox + real statuses + virtual Done, drag-and-drop between columns with the spec's invariants enforced server-side via `normalizeProjectStatusListIds`.
- Board cards and columns are one `BoardCard` / `BoardColumn` (`components/board-card.tsx`, `components/board-column.tsx`), shared by the list board and the project board (ADEV-156). A card draws `TaskRowContent`, so it looks like a list row, and uses the compact `TaskHeader` (chevron-up + `…` menu, no "Task Details" label) when expanded inline.
- Cards follow the Sort & Filters the person has set now (priority, assignee, due date, and a sort that overrides the list's saved `sortBy` / `manualSortOrder`) through `lib/board-live-filters.ts`, the same matchers as the list view (ADEV-145). Completion is not one of them: the Done column owns it. A project's board follows the filters saved with the person's project view instead, never those of the list opened before it (`lib/project-view-filters.ts`, ADEV-1442).
- **Done** is newest-completed first (`completedAt`, else `updatedAt`) whatever the sort (`lib/board-done-column.ts`). Each Done card shows its completed day as a pill under the title, "✓ on Nov 19", with the year only when it is not this year (`components/board-completed-on-pill.tsx`).
- **Done's header** shows its count with a period, "15 ✓ This week". It opens Today / This week / This month / This year / Pick a date… (no future days) / All time. The period filters the cards as well as the count; the week runs Monday to Sunday; the default is This week, kept per person on the device, per list on a list board and per project on a project board (`lib/board-done-since.ts`, `hooks/use-done-since.ts`, `components/board-done-since-picker.tsx`; ADEV-133).
- Default subtitles per the approved copy: Inbox / Ready / Doing / Waiting / Done.
- Tests: `tests/lib/project-status.test.ts`, `tests/lib/task-sort.test.ts`, `e2e/project-status-board.spec.ts`.

### Recently Completed Window (added 2026-05-11)

Each list now carries a `recentlyCompletedWindow` JSON config that decides
which completed tasks stay visible under the default completion filter.
The setting bounds the list view only. The board's Done column is bounded by
the board's Done period alone (This week by default, ADEV-133), so "This
week", "This month" and "All time" reach past the window (ADEV-191).

Stored shape (`TaskList.recentlyCompletedWindow`, nullable):

```
{ kind: 'duration', amount: N, unit: 'hour'|'day'|'week'|'month' }
{ kind: 'since-weekday', weekday: 0..6 }   // 0=Sun..6=Sat
{ kind: 'since-day-of-month', day: 1..31 }
{ kind: 'since-date', date: 'YYYY-MM-DD' }
null  ->  legacy 24-hour default
```

Surfaced in list Admin Settings → "Advanced — Recently completed window"
as a labeled dropdown. The picker offers: Last 24 hours (default), Last
7/14/28/30 days, Since last Sunday/Monday (this week), Since the 1st of
the month, and Since a specific date… (which reveals an inline date input).

### API v1 Surface (added 2026-05-11)

To unblock the iOS app, the v1 API now exposes the same project + board
primitives. All shapes are pinned by `lib/api-contracts/v1-ios-shapes.ts`
and `tests/api/v1-contract.test.ts`.

- **`V1List`** carries seven new fields: `projectId`, `listType`,
  `statusRole`, `statusOrder`, `statusDescription`, `statusCompleted`,
  `recentlyCompletedWindow`. Legacy lists return `projectId: null`,
  `listType: "regular"`, and `recentlyCompletedWindow: null` (legacy 24h
  default).
- **`PUT /api/v1/lists/[id]`** accepts `recentlyCompletedWindow` and
  round-trips it on GET. The body shape is the same discriminated union
  used on the web (see `lib/recently-completed-window.ts`).
- **`GET /api/v1/projects`** (scope `projects:read`) returns the caller's
  projects with embedded lists (regular + status, sorted by
  `listType` then `statusOrder`).
- **`POST /api/v1/projects`** (scope `projects:write`) creates a project
  and get-or-creates the caller's per-user global Ready / Doing / Waiting
  status lists. Inbox and Done remain virtual columns derived from task
  state, never stored.
- **`DELETE /api/v1/projects/[id]`** (scope `projects:delete`) detaches
  the project's domain lists then cascade-deletes the project and its
  status lists. Owner only.
- **`POST /api/v1/tasks` and `PUT /api/v1/tasks/[id]`** now call
  `normalizeProjectStatusListIds`, enforcing the same invariants the
  legacy `/api/tasks` routes do: at most one status list per task
  (statuses are per-user globals), and the completing status
  (`statusCompleted: true`) implies `completed = true`.

Both v1 and legacy `/api/projects*` routes share `lib/projects-service.ts`
so the two surfaces stay in lockstep (same seed data, same cascade).

New OAuth scopes: `projects:read`, `projects:write`, `projects:delete`.
The `mobile_app` scope group includes them — existing iOS clients that
re-request a token receive them automatically.

### Per-User Global Status Lists (added 2026-05-16)

The first board release seeded a fresh Ready / Doing / Waiting set **per
project**, producing dozens of duplicate `status` lists for users with many
boards — unscalable. Status is now a single per-user concept:

- Status lists are per-user singletons: `projectId = null`, `listType =
  "status"`, owned by the user. `ensureUserStatusLists` idempotently
  get-or-creates the set; `createProjectForUser` and `listProjectsForUser`
  both call it.
- `getProjectStatusLists` / `getProjectBoardColumns` /
  `getTaskProjectColumnId` / `resolveProjectColumnMove` dropped their
  `projectId` argument — every board renders the same global status columns.
- `normalizeProjectStatusListIds` clamps a task to at most one status list
  total (previously one per project).
- Migration `20260516000000_per_user_status_lists` deletes all existing
  per-project status lists; the helper lazily recreates per-user globals.
  Task-to-status memberships on the old lists were dropped — affected tasks
  fall back to the board's virtual Inbox.

### Superseded

- **Per-project status lists** (2026-08-01) — reverted on 2026-08-02. They
  reintroduced the duplication the 2026-05-16 migration removed: a user with
  two boards saw nine status lists in every picker.
- **`normalizeProjectStatusListIds`** — still enforces one-status-per-task
  across list memberships, which is now redundant for web writes since the
  field cannot hold two values. Retained for iOS-originated writes.

### Not Yet (tracked as follow-on work)
1. ~~**Project picker**~~ — **DONE** (AWTD-1660). The sidebar's Projects section lists the person's projects and opens a project board (`components/TaskManager/Sidebar/ProjectsSection.tsx`, `components/projects/ProjectBoard.tsx`). See PRODUCT_CONTRACT §9.
2. ~~**Attach an existing project to additional regular lists**~~ — **DONE** (ADEV-61). A sidebar list's menu offers Move to Project ▸ / Remove from Project, and a list dropped on a project header moves into it.
3. ~~**Project-level membership**~~ — **DONE** (task 6c20d125, 2026-08-01).
   `getUserRoleInList` resolves through `ProjectMember` alongside list
   membership, higher role wins (since 2026-10-04 in both directions: a plain
   list member who owns or administers the project is a list admin), and `listVisibilityWhere` carries the matching clause so
   visibility and role agree. The project owner resolves to `admin`, not
   `owner`, so owning a project does not grant deleting a list somebody else
   owns.
4. ~~**Project-level views**~~ — **DONE** as the project board: each chosen list is a row across the project's columns (AWTD-1660).
5. ~~**Rename / reorder / add-custom statuses UI**~~ — **DONE**: List settings → Statuses (`components/list-admin/ManageStatusesPanel.tsx`) writes `Project.customStates` (AWTD-562) and offers the preset columns. Custom states are Project-Mode only.
6. **Edit project metadata** — the name is editable in Project settings (ADEV-48), and so are goals and guardrails (ADEV-179). `description`, `color` and `imageUrl` are still seeded once from the originating list and never updated.

These can ship incrementally after the v1 board lands.
