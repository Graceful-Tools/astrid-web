# Shared patterns — what core decides, what each client builds once

*Why the same fix keeps being made twice, the model that stops it, and the numbered list of what
already follows that model and what has to change. Web and iOS first; Android and Windows follow.*

**Task:** ADEV-942. Jon, 2026-12-18: *"We had to fix lots of inconsistency, which seems to indicate
we are not yet creating the right abstractions."*
**Snapshot:** astrid-web `main` `4e59eb20`, astrid-ios `iosdev` `75989237`, astrid-core `main`
`3f543ae`, all 2026-12-18. Every `file:line` refers to those revisions.
**Companion:** [`UI_CONVERGENCE_AUDIT_2026-12.md`](./UI_CONVERGENCE_AUDIT_2026-12.md) covers what a
person *sees* differ (colours, sizes, glyphs). This document covers why the code lets things
differ: structure, not values. The rule for new work is in
[`FIXALL_WORKFLOW.md`](../FIXALL_WORKFLOW.md) → *Fix the pattern, not the place*.

## 1. What the last five weeks show

| | Commits (no merges) | Fixes that made one surface match another |
|---|---|---|
| astrid-web | 833 | about 45–50 |
| astrid-ios | 387 | about 80 (45 parity fixes, 15 ports to a twin surface, 21 moves of a Swift copy into core) |

The fixes cluster in a few patterns, and the same pattern was fixed on each surface in turn:

- **The add-task input.** Web: "a project's quick add picks the list", then a day later "the
  status board's quick add offers the List row". iOS: "a project's composer has no list picker",
  reversed two days later by "a project's quick-add sheet picks the list", then the board, then the
  Mac.
- **A project's view is the list's view.** Web took five fixes to make the project header the list
  header. iOS took nine to make a project's rows, board, scrolling, swipes and details behave as a
  list's do.
- **Boards and cards**, **the sidebar**, **task details and pickers**: the same shape.

Three causes sit under all of them.

1. **A shared component is not a shared pattern.** Web has one `QuickAdd` and iOS one
   `QuickAddTaskView`, and both drifted anyway, because each call site passes its own props: its own
   gate, its own users, its own key handler, its own idea of what happens after create. The
   component is shared; the *decisions* are made again at every call site.
2. **Core answers the pieces, not the whole.** Core owns the composer's parsing, defaults,
   placement and list choices as separate rules. Nothing answers "what does the composer show and do
   *here*", so each client assembles the pieces, per surface. For the header, the empty list and the
   look of a picker, core has nothing at all.
3. **Web cannot ask core in the browser for most rules.** The browser build answers 34 of core's 81
   rules. For the rest web keeps a TypeScript copy, so web and iOS agree only while two
   implementations are kept in step by hand.

On iOS there is a fourth: the Mac compiles all of `Astrid App/` except about 120 files, and those
120 are the screens and pickers. About 5.3k lines of views serve both apps; about 30k (iOS) and
19.6k (Mac) are written per app.

## 2. The model

Three layers, each with one job. This is rule 4 of [`DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md) ("the
core decides what, the tokens decide how") carried one level up, from a control to a whole pattern.

| Layer | Decides | Lives in |
|---|---|---|
| **Pattern model** | *What* a pattern shows and does on a given surface: which controls, in what order, with what defaults, who may use it, what happens next | astrid-core: a rule that takes a **surface context** and returns the whole answer, with fixtures |
| **Tokens and strings** | *How* it looks and what it says | astrid-core: `design/tokens.json`, `strings/` |
| **One component per pattern, per platform** | Drawing the model with the platform's toolkit | Each client, once. A surface passes **where it is** (`{ surface, list or project, column }`), never **how to behave** |

What this rules out:

- A call site that passes a gate, a user list, a default or a handler the pattern could have worked
  out from where it is.
- A second component for the same pattern on another surface (project, board, Mac, share sheet).
- A client-side copy of an answer core gives.

What a platform still owns: layout for its input (a sheet on a phone, a popover on a desktop), its
native controls, and anything in the "may add, not change" rule. A project is a different *source*
for the list and board surfaces, not a different component tree.

## 3. Already shared — keep, and copy the shape

| # | Dimension | Core | Web | iOS and Mac |
|---|---|---|---|---|
| S1 | Colours, spacing, radius, shadow, type, motion | `design/tokens.json` | vendored, `packages/astrid-design` | vendored, `AstridTokens.swift`, hash-checked |
| S2 | Row, board column, board card, chip and pill geometry | `layout.*`, `pill`, `state` tokens | reads them (a few literals left, see A14) | tokens exist; many literals left (A14) |
| S3 | Shared art: checkboxes, agent marks, board-state symbols | `design/assets` | vendored | generated; iOS still draws PNGs (register DS21) |
| S4 | Permissions: who may do what | `permissions`, `listAccess` | core only, no TypeScript rule (ADEV-304) | core through UniFFI |
| S5 | The task row's content | `rows` → `TaskRow` | `TaskRowContent` is drawn by row and card | `TaskRowView` is the row and, with `surface: .boardCard`, the card |
| S6 | Board columns, which cards a column holds, their order | `board`, `board_cards`, `board_rows` | `BoardCard` and `BoardColumn` are one each (ADEV-156) | one `BoardColumnView` in `PagedBoard` for lists and projects |
| S7 | A project opened as a list of its lists' tasks | `project_view` | used by the flat project board | `ProjectViewRule` |
| S8 | Empty board column: words and art frame | `board.empty.*`, `empathy` | `AstridEmptyState` | `BoardColumnEmptyMessage`, `AstridSpeechBubble` (both apps) |
| S9 | Smart parsing of a typed title | `parse/smart` | asked first | `SmartTaskParser` |
| S10 | Picker *options*: due, assignee, list, repeat, reminder | `rows/*_picks` | partly | task details, through `PickerAnswers` |
| S11 | Task details: field order and which rows show | `detailLayout` | **copy**, see A7 | core |
| S12 | Waiting, attention, results, questions, decisions | their rules | server through core; a TypeScript mirror remains (A7) | core (two small Swift copies, A13) |
| S13 | Shared wording | `strings/catalog.json`, `strings/shared` | vendored | **not read**; keys kept equal by hand |
| S14 | Pills, the Done header, the quick-changer frame, list-settings editors | — | — | one view for both apps |

## 4. What changes

Each row names the pattern, what is wrong, and the task that fixes it. **C** rows are astrid-core,
**W** web, **I** iOS and Mac.

### A. The add-task input

| # | Today | Becomes | Task |
|---|---|---|---|
| A1 | Core answers placement, defaults, parsing and list choices separately; nothing answers the composer as a whole. No composer tokens | One `composer` rule: surface context in; gate, placement, placeholder, defaults, option rows, List choices and after-create out. Fixtures per surface. Composer tokens | **C1** ADEV-943 |
| A2 | Web: six call sites of `AddTaskInput`; four different "may add" gates (two surfaces have none); board columns pass no users and a no-op key handler; defaults worked out twice; `#list` matched two ways | One `useTaskComposer(context)`; call sites pass only where they are | **W1** ADEV-946, then **W4** ADEV-950 reads core's model |
| A3 | iOS works out a new task's defaults in Swift (`QuickAddTaskView.swift:284-320`, `:655-715`); the Mac asks core. Who options are built in Swift on both | Both ask core | **I1** ADEV-953 |
| A4 | iOS: `QuickAddTaskView` called three ways. Mac: `MacQuickAddBar` at four sites plus `QuickEntryView`. Share extension: a third design, in hardcoded English | One composer model feeds all of them | **I4** ADEV-957 |

### B. Pickers and the task-options sheet

| # | Today | Becomes | Task |
|---|---|---|---|
| A5 | Web: quick add's sheet (`priority-assignee-picker.tsx`, 589 lines) has its own priority buttons, member fetch and List select; task details uses `PriorityPicker` and `UserPicker`. The per-task sheet is wired in four places with three gates and three column lookups | One editor per field for both; one `useTaskOptionsSheet` | **W2** ADEV-947 |
| A6 | iOS and Mac: every field picker written twice (iOS, Mac), and a third time inside iOS quick add. Priority-to-colour written about ten times, reading the light palette | One editor per field in both apps; one `palette.priorityColor` | **I2** ADEV-954 |

### C. Rules web decides again

| # | Today | Becomes | Task |
|---|---|---|---|
| A7 | The browser build answers 34 of 81 rules. Web has no caller for `quickAddDefaults`, `leadingPicker`, `listChips`, `detailLayout`, `nesting`, `projectViewDrop`, `listDefaultPicks`, `shortcut`, `sidebar`, `copyOnly`, and keeps TypeScript copies (`lib/task-leading-control.ts`, `lib/list-flavors`, `lib/subtask-nesting.ts`, `lib/task-board-status.ts`, `lib/project-status.ts`, `lib/waiting-rules.ts`) | The browser build answers them; web asks and deletes the copies, one rule per PR. A copy that still generates a contract fixture (`lib/project-status.ts`, `lib/task-leading-control.ts`) goes only after its fixture is core-owned | **C2** ADEV-944, then **W5** ADEV-951 |

### D. List and project surfaces: rows, cards, boards, header, empty, loading

| # | Today | Becomes | Task |
|---|---|---|---|
| A8 | Web: the status board's cards get mobile, copy and touch-drag handlers, the project board's do not; `ProjectListView` stubs out drag, copy and virtualisation; the two boards place and sort cards by different code | One `BoardSurface` and one `TaskListSurface` that take a source (list or project) | **W3** ADEV-948 |
| A9 | Web: the header's buttons are assembled in four places, with a module-global store to reach the project board. iOS: three header implementations | One `SurfaceHeader` per platform | **W3** ADEV-948, **I3** ADEV-955 |
| A10 | Core has no header model: which controls a list, a system list, a project and a board show is each client's guess (on web a system list's funnel opens settings) | `surfaceHeader` rule and header tokens | **C3** ADEV-945, then **W6** ADEV-952, **I5** ADEV-958 |
| A11 | The empty list: a Swift rule on iOS, separate `mac.empty.*` keys on the Mac, a bare text in iOS's project view, a hand-drawn box on web's project board, nothing on web's project list | `emptyState` rule in core; one empty state per platform | **C3**, **W3**, **W6**, **I5** |
| A12 | Loading: no shared primitive; ad hoc spinners in 40+ web files, `ProgressView()` about 86 times on iOS and Mac | One `Loading` primitive on web (iOS follows when the surfaces merge) | **W3** ADEV-948 |
| A13 | iOS and Mac: `BoardCardMeta` is called by the Mac only; the Mac card is its own struct; identical chip code in `TaskRowView` and `MacTaskRow`; the Mac has three boards and one rewrites the column. Swift copies of `asks_in_lane`, the board status and one permission check | Shared row pieces in both targets; one Mac board column; the copies ask core | **I3** ADEV-955 |
| A14 | Literals that restate a token: `TaskRowView.swift:326,331,298-305`, `BoardColumnView` drop ring, `MacQuickAddBar.swift:171,175`; web `quick-add.tsx:300,338` | Read the token | with **I3**, **W4** |

### E. Specs the design system still owes

| # | Today | Becomes | Task |
|---|---|---|---|
| A15 | `DESIGN_SYSTEM.md` "Still to write": task row, sidebar row, comment bubble, pickers. No tokens for a picker row or sheet | Picker and task-row specs and tokens | **C3** ADEV-945, **W6** ADEV-952 |

### F. Guardrails

| # | Today | Becomes | Task |
|---|---|---|---|
| A16 | Web's `check:reuse` is lexical; it cannot see two components doing one job, or a TypeScript copy of a core rule | A register of UI patterns with one home each, and a count of core-rule copies that only goes down | **W7** ADEV-949 |
| A17 | iOS's parity contracts were each added after that drift shipped; none compares iOS with the Mac; the share extension is not counted | A register of twin views; a PR that changes one twin without the other fails | **I6** ADEV-956 |
| A18 | The workflow asked "which repo?" but not "which layer?" | *Fix the pattern, not the place* in `FIXALL_WORKFLOW.md` (this change) | done here |

## 4b. Where each pattern is mounted (ADEV-983)

Work items say what to build; this says where it is drawn. Four of the regressions in §1 were a
second surface that owned its own header or footer and was on nobody's list. One table per
pattern: the surface, the component that draws the pattern there, and the layouts it shows on.
`npm run check:pattern-homes` fails when a file imports a pattern's entry component and is not
named here and in `mounts.surfaces` of `tests/rules/pattern-homes.json`. **Add the row in the
same change that adds the mount.** A change to the pattern attaches a screenshot for every row
(FIXALL_WEB.md → *For UI tasks: look at it*).

### The add-task input (entry: `components/TaskComposer`)

| Surface | Drawn by | Phone | iPad | Desktop (sidebar open / collapsed) |
|---|---|---|---|---|
| List, and a saved view | `components/TaskManager/MainContent/MainContent.tsx` | footer | top | top |
| List, shell mount | `components/TaskManagerView.tsx` | footer | top | top |
| Project list | `components/projects/ProjectListView.tsx` | footer | top | top |
| Board column (list board and project board) | `components/board-column-quick-add.tsx` | in the column | in the column | in the column |
| Task details | none: subtasks use their own row | — | — | — |

Who is offered it is core's `composer` rule. The composer hands core the projects the browser has
loaded, because a list does not say who is in its project, and they may add to it (ADEV-1526).

### Board columns (renderer: `components/board-columns.tsx`)

`lib/board-presentation.ts` decides each column's cards and their order (Done period, attention
first), and `hooks/use-board-card-actions.tsx` moves a card and opens its options. Fix a board there.
All three layouts draw with it (ADEV-1477), and `tests/components/board-shared-components-adev-156.test.ts`
fails when another file mounts a `BoardColumn` or `BoardCard`. `e2e/surface-board-behaviour.spec.ts`
holds all three to one behaviour on a desktop, an iPad and a phone.

| Layout | Drawn by | Uses the one renderer |
|---|---|---|
| A list's board | `components/project-status-board.tsx` | yes |
| Project board, flat | `components/projects/ProjectBoard.tsx` | yes (ADEV-1497) |
| Project board, a row per list | `components/projects/ProjectBoard.tsx` | yes, once per row (ADEV-1499) |

A board says who may move a card with `canMove`; a card it refuses is read-only: it opens, but does
not drag, open the options sheet or complete. A project's board asks `taskWriteAccess`
(`lib/list-permissions.ts`), because it can hold a card of a list the person may only view.

Anything that acts on several selected tasks, and task details, ask `useTaskEditAccess`
(`hooks/use-task-edit-access.ts`, ADEV-1503). It knows who is in the list's project, which a task's
own copy of its list does not say. Never ask `canUserEditTask` with `task.lists[0]`.

### Loading, failed, empty, filtered or ready (`useSurfaceState` in `hooks/use-first-load.ts`)

One hook answers for every surface (ADEV-1472): which read brings its tasks (the account's, a public
list's own, or a search), what that read has said, and which read Retry repeats. A surface passes
where it is, whether it has a task to draw and whether a filter hides any. `FirstLoadGate` draws
loading and failed; the words for no tasks are astrid-core's `emptyState` rule. Tasks already on
screen are always `ready`, so a failed refresh never takes them away.

`filtered` means tasks are hidden, not that a filter is on (ADEV-1519): a list with no tasks is
`empty` whatever its filters say, and so is a saved view that nothing matches. `filtersHideTasks`
(`lib/filters-hide-tasks.ts`) answers for a list and `projectFiltersHideTasks`
(`lib/project-view-filters.ts`) for a project. A search that finds nothing is always `filtered`.

| Surface | Asks from |
|---|---|
| List, saved view, search results, somebody else's public list | `components/TaskManager/MainContent/ListEmptyState.tsx` |
| A list's board, somebody else's public board | `components/project-status-board.tsx` |
| Project board, flat and a row per list | `components/projects/ProjectBoard.tsx` |
| Project list, and a project with no lists | `components/projects/ProjectEmptyState.tsx` |

`tests/components/surface-states-adev-1472.test.tsx` holds each surface to all five states. Add a new
surface to it. A list or a project's list says core's `empty.filtered` when it is `filtered`; a board
keeps its empty columns, each with its own words.

Nobody who may not add a task is asked to (ADEV-1534). `useComposerAnswer`
(`hooks/use-composer-answer.ts`) gives the add box and the empty state the same `canAdd`, so a surface
never asks for a task it offers no box for.

### Sort & Filters (rows: `components/list-settings/SortAndFilterRows`)

| Surface | Drawn by | Phone | iPad | Desktop |
|---|---|---|---|---|
| List: the funnel's sheet, and the list settings tab | `components/list-sort-and-filters.tsx` | ? | ? | ? |
| Project: the funnel's sheet | `components/projects/ProjectSortAndFiltersPopover.tsx` | sheet | sheet | sheet |
| My Tasks: the funnel's sheet | `components/fixed-list-settings-popover.tsx` | sheet | sheet | sheet |

astrid-core decides the rows, their choices and their order (`listFilterOptions`,
`projectViewFilterOptions`; ADEV-1450), so a choice added there is on a list, on My Tasks and on a
project with no web change. My Tasks has a list's rows without Who, being what is assigned to you
(ADEV-1560). `sort-and-filter-groups.ts` asks it and holds the same rows for before it has loaded.
Web adds its words and colours, the people Assignee and Assigned by name, the GitHub field filter
(lists only), and draws Sort first. A new **filter** also needs somewhere to be saved: a column on
both saved views and its name in `lib/view-filters.ts`, which Clear all, the "Filtered" line and both
views read (ADEV-1443). `tests/rules/view-filters-parity-adev-1443.test.ts` fails on the re-pin until
it has them.

What the filters keep: a project asks core for all of them (`lib/project-view-filters.ts`). A list and
its board ask core for Assigned By, Repeating and List Membership in one place
(`lib/list-view-filters.ts`, ADEV-1565), and My Tasks asks it for those three and Board State
(`lib/my-tasks-filters.ts`); the rest are live filters matched on web.

My Tasks alone has "Assigned to me by others" (`includeAssigned`, ADEV-1741, core D81 point 10), under
the date filter. It adds what others gave you past that filter and nothing else, so it is not in
`lib/view-filters.ts`: the "Filtered" line ignores it and Clear keeps it. A list and a project hold
other people's tasks too, so core does not offer it there.

The other system lists (Today, Not in a List and so on) offer fewer values in the same popover and share the options and the row (`filter-options.tsx`), not this component.

### The "Filtered" line (`components/list-settings/FilteredLine.tsx`, ADEV-1707)

One thin line above the tasks, only while filters are on: what they are, and **Clear**. Tapping the
words opens Sort & Filters. The gear and the Sort & Filters button never change with filters
(ADEV-1165, ADEV-1185), and this line is what tells a screen reader.

| Surface | Mounted by | Clear writes to |
|---|---|---|
| List and its board, saved filter, other system lists | `components/TaskManager/MainContent/ListFilteredLine.tsx` | the person's view of the list; a system list keeps nothing |
| My Tasks | the same file | the person's My Tasks preferences |
| Project list and project board | `components/projects/ProjectBoard.tsx` | the person's view of the project |

astrid-core decides when it shows, its words and what Clear does (`filteredLine`, ADEV-1706), so a new
filter is named with no change here. Clear keeps the sort. A search shows no line: it looks through
every list. Web's GitHub field filter is not one core knows, so the line neither names nor clears it.

**Hide** puts the line away for that list, project or My Tasks, in this browser, and leaves the filters on
(`hooks/use-filtered-line-hidden.ts`, ADEV-1750). An added or changed filter brings it back: core
decides that (`filteredLineHidden`, ADEV-1753), and the browser only keeps what core says to. A page
reload or a pull down on the task list shows a hidden line for 8 seconds.

Fill in a cell you have looked at; leave `?` for one you have not, rather than guessing.

## 5. Order

1. **Now, in parallel, no core change needed:** W1, W2, W3, W7 on web; I1, I2, I3, I6 on iOS. These
   give each pattern a single home, so the core adoption that follows is one change per client.
2. **Core:** C1 (composer), C2 (browser build), C3 (header, empty list, pickers).
3. **Adoption, each waiting on its core task:** W4 and I4 on C1; W5 on C2; W6 and I5 on C3.

Left for a later pass: comments and chat (`CommentSectionViewEnhanced` 1765 lines against
`MacCommentThread` 583), the sidebar, settings, the rest of task details on the Mac, iOS reading
core's string catalog (S13), and Android and Windows adopting each core model as it lands.
