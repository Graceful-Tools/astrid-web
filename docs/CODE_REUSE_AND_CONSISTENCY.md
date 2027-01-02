# Code Reuse & Cross-Platform Consistency

This is the current reuse contract for Astrid Web. The original 2026-07-25
proposal has been implemented; mutable backlog counts and rollout phases are not
kept here.

## Canonical homes

| Concern | Canonical home | Required use |
|---|---|---|
| A value that may be missing, in a database call (ADEV-1721) | `lib/prisma-values.ts`: `definedOnly` for written fields, `toJsonColumn` for a JSON column | Prisma throws on any key set to `undefined`. Never wrap a `where`: require the id first, or add an optional filter with `...(value ? { key: value } : {})` |
| What a failed write means (ADEV-1722) | `lib/prisma-errors.ts`: `isUniqueConstraintError`, `isNotFoundError` | Never compare `error.code` with `'P2002'` or `'P2025'`: Prisma 8 reports both another way, so the check stops working when its query moves. More in [the migration plan](./architecture/PRISMA_8_MIGRATION.md#shared-pieces) |
| List/task permissions — **the rules** | `lib/list-permissions.ts` | Who may do what, and the Prisma clause that expresses it: `getUserRoleInList`, the `canUser*` predicates, `listVisibilityWhere()`. Never reproduce owner/admin role math, and never hand-roll a visibility `OR`. The predicates are decided by astrid-core and nothing else (`lib/core-rules/list-permissions-core.ts` on the server, the browser door in the client; AWTD-1061, ADEV-304) — call them, never the core directly |
| Who is on a list (ADEV-1580) | `lib/list-people.ts`: `listPeopleIds`, `taskPeopleIds`, and `onListWhere(userId)` for a query; `readPeopleOnLists` in `lib/list-people-read.ts` when the row itself goes on the wire | Owner, seats, and the project's owner and members. Load the list with `LIST_PEOPLE_SELECT`. Never build an audience or a membership filter from `listMembers` (`tests/rules/list-people-come-from-one-helper-adev-1580.test.ts`), and never read a project's other lists: a guest on one must not hear of a sibling |
| List/task permissions — **the roster** | `lib/list-member-utils.ts` | Turning a list payload into people: `getAllListMembers`, `getListMemberIds`, `hasListAccess`. Built ON TOP of the rules module, which it imports; it must never answer a permission question the rules module does not |
| User-facing copy | `lib/i18n/locales/*.json` | Use `t("...")`; shared Web/iOS wording also follows [`PRODUCT_CONTRACT.md`](./PRODUCT_CONTRACT.md) |
| Colours, spacing, radius, type, motion | `packages/astrid-design/` (astrid-core's design tokens, vendored) | `var(--astrid-*)` in CSS; `lib/design/priority.ts` for priority; `lib/design/tokens.ts` where CSS cannot reach. Never restate a shared value. See [`specs/DESIGN_SYSTEM.md`](./specs/DESIGN_SYSTEM.md) |
| Priority marks, avatar initials, the list colour choices (ADEV-947) | `lib/priority-glyph.ts` (`PRIORITY_GLYPHS`, `priorityGlyph`, `splitPriorityMarks`), `getInitials` in `lib/initials.ts`, `LIST_COLOR_PALETTE` in `lib/brand/colors.ts` (a copy of the tokens' `palette.list`, pinned to it by a test) | Never write `○ ! !! !!!` out, never re-implement initials, never restate the palette hexes |
| Choosing a priority | `components/ui/priority-picker.tsx` (`PriorityPicker`) | One component, two sizes: `row` in task details and list settings, `sheet` in the options sheet and quick add. Never draw the four choices by hand |
| The task-options sheet (ADEV-947) | `components/task-options-sheet.tsx` (`TaskOptionsSheet`), rules in `lib/task-options-sheet.ts` | A surface passes the task, its board's columns if it has a board, and where a change goes. Whether the leading control opens the sheet is `taskOptionsSheetOpens({ task, currentUserId, surface })`; the current column is `taskOptionsColumnId`. Never mount `PriorityAssigneePicker` for an existing task, and never gate it with `isSomeoneElsesTask` or `leadingControlOpensOptions` at a call site (`check:pattern-homes` holds the import). |
| May this agent be offered or given work (ADEV-1476) | `lib/ai/assignable-agents.ts` (`loadAgentSettings`, `agentEligibility`), `lib/assignable-users.ts` (`decideAgent`) | Never work out Off, not connected or not yours at a call site. Load the settings once and pass them in |
| Choosing who (ADEV-961) | `lib/assignable-users.ts` (`assignableUsersUrl`, `sortAssignableUsers`, `isAssignable`), `components/person-choice.tsx` (`PersonChoice`) | Never build the `/api/v1/users/search` URL by hand, never write a second "agents first" sort, and never draw a person row (avatar, name, the not-connected line) yourself. The sheet lists people and task details searches them: two interactions, one row and one request. `LIST_COLOR_PALETTE` stays a copy of the tokens' `palette.list` (the token JSON would join the first load); `tests/lib/assignable-users-adev-961.test.ts` fails if the two differ |
| Reading data in a component (ADEV-1471) | `useAsyncData` with a `queryKey` (`hooks/useAsyncData.ts`); a save per row is `useAsyncAction` there; provider keys and Copilot's sign-in are `hooks/use-provider-status.ts` | Never guard a late answer with your own request counter, `cancelled` flag or mounted ref. The key is what the data is about (a list, a channel); a search term goes in `deps`. Pass the fetcher's `signal` to the request |
| An "are you sure?" step | `components/ui/confirm-dialog.tsx` (`ConfirmDialog`, ADEV-159) | Never hand-roll a `fixed inset-0` overlay for a confirm. It brings the focus trap, Escape and the scrim, sits above the settings modal, and returns focus to what opened it. A dialog with fields uses `components/ui/dialog.tsx`, with `ABOVE_MODAL_LAYER` when it opens over settings |
| Adding a task (the composer, ADEV-946) | `components/TaskComposer.tsx`, rules in `lib/task-composer.ts` | A surface passes a context (`{ surface, listId, projectId?, column? }`), never users, a permission gate or a key handler. Who may add here (`composerAccess`), who the assignee picker offers (`composerMembers`), the card's list/status, and the `#list` matcher (`listNameMatchesHashtag`, `lib/quick-add.ts`) live there. The bar's default priority/assignee is `composerDefaultsForDisplay` (also in `lib/task-composer.ts`), the display half of the write-side `applyTaskDefaultsWithPriority` |
| A UI pattern that appears on more than one surface (the add-task input, task row, board card and column, field pickers, the task-options sheet, surface header, empty state) | One component or hook per pattern; the register and the tasks moving each pattern there are in [`specs/SHARED_PATTERNS.md`](./specs/SHARED_PATTERNS.md) | A surface passes where it is (surface, list or project, column), never how to behave (a gate, a member list, a default, a handler). No second component for a project, a board or a phone. What the pattern shows and does is astrid-core's answer where core has one: call `lib/core-rules/`, never keep a TypeScript copy. A file that still generates a contract fixture (ASTRID.md → *Cross-platform contracts*) is the source, not a copy: it changes here first and is deleted only once the fixture is core-owned |
| List settings rendering | `components/TaskManager/MainContent/ListSettingsHost.tsx` | Keep layout variants behind the shared host |
| Cross-platform behavior | [`PRODUCT_CONTRACT.md`](./PRODUCT_CONTRACT.md) | Update the contract when permissions, shared copy, or shared interaction behavior changes |
| API wire behavior | [`API_CONTRACT.md`](./API_CONTRACT.md) | Update the stable contract instead of documenting shapes at call sites |

Thin compatibility re-exports are allowed when removing one would create noisy
consumer churn, but the implementation must remain in the canonical module.

**Do not give a local helper the name of an exported permission predicate.**
Three routes declared their own `canAccessList` while `lib/list-member-utils.ts`
exports one, and the two did not agree: the export returns true for ANY list
whose privacy is `PUBLIC`, the local copies checked membership only. So the
obvious tidy-up — delete the copies, import the shared one — would have widened
access to every public list with nothing going red (task 3baa6e7c). Import the
helper, or name yours after what it actually does.
`tests/rules/permission-helpers-are-not-shadowed.test.ts` enforces both this and
the hand-rolled-visibility rule.

## Enforcement

- `npm run check:reuse` is strict and fails on inline owner/admin checks,
  hardcoded add-task copy, and brand literals outside their canonical homes.
- `npm run check:pattern-homes` (run by `check:reuse`, ADEV-949) is the check that sees
  what the lexical rules cannot. `tests/rules/pattern-homes.json` holds two registers:
  **single-home imports** (a UI pattern's internals, such as `QuickAdd` or
  `priority-assignee-picker`, may be imported only from its home; today's outside importers
  are an `allowed` budget that only goes down) and **core-rule shadows** (TypeScript files that
  still re-decide a rule astrid-core answers; the count never rises, and a new `lib/` file whose
  header points at `crates/astrid-rules` or says "canonical in astrid-core" must call
  `lib/core-rules/`). Both fail in the other direction too: a budget that could be lower must be
  lowered in the same change. `tests/rules/pattern-homes-check.test.ts` holds a failing and a
  passing fixture for each rule.
- The same check holds a third register, **stale responses** (ADEV-1475): only
  `hooks/useAsyncData.ts` may drop a late answer. In files that import React it finds a flag or
  mounted ref the effect's cleanup flips, a ref compared with a captured value once an answer is
  back (a request counter, a latest-key ref), and an `AbortController` aborted by the cleanup or
  by the next request. Read the data with `useAsyncData` and a `queryKey` instead. Places older
  than the rule, and the few the hook does not fit (a read the whole page shares, a write, a
  device), are in `staleResponses.allowed` with a count and a reason. The counts only go down:
  when you move one to the hook, lower its count or remove it. A new exception is a visible edit
  with its own reason. The detection is `scripts/lib/stale-responses.ts`, with fixtures in
  `tests/rules/stale-responses-adev-1475.test.ts`.
- The same check holds a fourth register, **list and project parity** (ADEV-1687). Every component
  in the settings and project folders is listed in `listProjectParity` as `both`, `list` or
  `project` with the reason the other has no such thing, or `owed` with the task that builds it.
  A new file that is not listed fails. Before you list it, look for the piece that already does this
  for the other and make that one take either. `owedBudget` only goes down. The rule is
  `scripts/lib/list-project-parity.ts`.
- `tests/rules/oversized-files-ratchet.test.ts` holds a line limit for each file over 800 lines
  and fails when one grows or a new one appears. It also fails when a file shrank and its limit
  did not: run `npm run sizes:lower`, which lowers those limits (ADEV-1475).
  The command never raises a limit. It lists a file that is over and exits 1; take a piece out of
  the file, or raise the number by hand with the reason in the commit message.
- ESLint's `no-restricted-syntax` rules are the machine-enforced source; the
  script is the human-readable rollup.
- ESLint's `no-restricted-imports` keeps each vendor SDK (Upstash, Vercel Blob,
  Azure, aws4fetch, Resend, nodemailer) in its driver files, so every deployment
  runs one code path with the backend chosen by env. The list is
  `scripts/lib/vendor-sdk-boundaries.mjs`, and
  `tests/rules/vendor-sdks-stay-in-their-drivers.test.ts` also catches dynamic
  `import()` and `require()` (AWTD-1463).
- `npm run check:design` (and `tests/rules/design-metrics-ratchet.test.ts`, which runs
  the same count in Vitest) fails when a count of hand-written colours, sizes,
  durations or JSX copy rises above its budget. Budgets only go down.
- `ASTRID.md` requires a reuse search before new helpers, keys, or components are
  introduced.
- `npm run check:docs` prevents competing canonical documentation headings and
  missing documentation-owner index entries.

## Reproduce the current state

Run these commands instead of copying counts into documentation:

```bash
npm run check:reuse
npm run docs:metrics
```

The first command reports current policy violations. The second derives
architecture/refactoring measurements from the checked-out tree. A zero-result
search is only evidence about the search performed, so inspect names and imports
before declaring an abstraction absent.

## Change checklist

1. Search for an existing helper, key, component, and contract before writing.
   For anything a person sees or does, name the pattern and list every surface that shows it
   ([`FIXALL_WORKFLOW.md`](./FIXALL_WORKFLOW.md) → *Fix the pattern, not the place*): fix it in
   astrid-core if another client would need the same answer, else in the pattern's one component,
   and on one surface only with a stated reason.
2. Add missing behavior to its canonical home rather than introducing a parallel
   implementation.
3. Update `PRODUCT_CONTRACT.md` when behavior or copy is shared with iOS/Mac.
4. Run `npm run check:reuse` and the task-appropriate gate from
   [`CLI_OPERATIONS.md`](./CLI_OPERATIONS.md#4-quality-gates).
