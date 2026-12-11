# Spec: The project view

*Spec of record for what opening a project shows, on every platform. Proposed by Jon on
2026-12-08: "make the project view kind of a list of lists".*

Status: **decided, not built** (2026-12-08). Core: ADEV-709; web ADEV-710, iOS and Mac
ADEV-711, Android ADEV-712, Windows ADEV-713. Companion to
[PROJECT_MODE.md](../product/PROJECT_MODE.md), which governs gating and the one-primitive
rule, and to astrid-core's `docs/CONTRACTS.md`, which will hold the rule's fixtures.

## The problem

A project groups lists. What you can do with the group depends on where you are:

- **Web and Mac** open a project as one board with a lane per list (AWTD-1660, AITD-674;
  rule in astrid-core `crates/astrid-rules/src/board_rows.rs`).
- **iOS** lists a project's lists in the sidebar and lets you choose which are lanes
  (`BoardRowsEditor.swift`), but tapping the project opens nothing. **Android** is the same
  or less. Lanes do not fit a phone, so there is nothing to port as it stands.
- **Nowhere** can you see the whole project as one flat board or as one list.

Jon wants three ways to look at a project: in lanes, as one board with each card's lists
shown on it, and as one long list.

## The idea: a project opens like a list

Three view modes would be three new things to learn and to build five times. They are not
needed, because two controls that every list already has produce all three:

| What Jon asked for | How you get it |
| --- | --- |
| One long list of every task | Open the project in **list** view |
| One board for the whole project | Switch to **board** view (the existing list/board switch) |
| Lanes, one per list | Board view, **sorted by List** |

So the rule is: **a project opens like a list whose tasks are the tasks of its lists.**
Everything a list can do, the project view can do the same way: the list/board switch,
Sort & Filters, the board's columns, search, bulk edit.

The only addition is one sort option, **List**, offered only in a project view. Sorting by
list groups the tasks by list:

- in list view, as sections, one per list;
- in board view on a wide screen, as lanes (today's project board);
- in board view on a phone, as sections inside the column you are looking at.

That gives a fourth arrangement nobody asked for and nobody has to build separately: the
list view in sections.

## The rule

1. **Contents.** The project view holds every task in the project's lists that the viewer
   can see. "The project's lists" is the existing per-person choice (`ProjectBoardView`,
   today called board rows): none saved means all the project's own lists. A task in two of
   the lists is one task.
2. **Lists show on the task.** Each row and card carries its lists as chips, using the list
   chips rows already draw. The chips are every list the task is in that the viewer can see, the project's
   lists first, in the project's order, then the others (Jon, 2026-12-08). A list the
   viewer cannot see is never named. Rows in list view also carry the status pill that list
   rows already draw (AITD-613). Sorted by List, the chip for the group's own list is
   dropped, as a list hides its own chip today.
3. **Columns** are the project's columns, and a card's column is `board::column_for`
   against them, as the lane board already does. A card cannot sit in one column on its
   list's board and another on the project's.
4. **Filtering by list** is the existing "in lists" filter, limited to the project's lists.
   It needs the board to follow the list's filters (ADEV-695). Priority, assignee and due
   date work as on any list.
5. **Sorting.** Every existing sort works. **List** is the new one, and is the default on
   wide screens so web and Mac look as they do now. On a phone the default is the list's
   usual automatic sort.
6. **Hand-arranged order belongs to a list.** A list's manual order is stored on the list
   and shared by its members. A project has none. So dragging to reorder works inside a
   lane or section (sorted by List), and writes that list's order. In the flat board,
   dragging a card to another column changes its status; dragging within a column does
   nothing. No project-level order is added.
7. **Adding a task.** A task must live in a list. Sorted by List, a new task goes into the
   lane or section it was added in. Otherwise it goes into the list the view is filtered
   to, if it is filtered to exactly one; failing that, the project's **default list**. The
   composer is the list's own add-task box, and says which list in its placeholder; `#list`
   picks another, as on any list (ADEV-822: no project-only picker).

   The default list is the first of the project's lists until the person picks another
   (Jon, 2026-12-08). They pick it where they already choose and order the project's lists
   (the board rows editor), by marking one list as the default. It is saved per person
   with the rest of their view, and falls back to the first list if the chosen one is
   removed from the project or from their lists.
8. **Your view is yours.** List or board, the sort and the filters are saved per person per
   project, beside the lists they chose. A shared default for a project, in the manner of
   ADEV-694, is out of scope until someone asks.
9. **A project with one list** draws no lanes, sections or chips: it looks like that list.
10. **Opening it.** The project's name in the sidebar opens the project view on every
    platform. Its chevron still expands its lists.

## What this is not

- **Not a new kind of list.** Nothing is stored as a list. The project view is derived
  from the project and the viewer's choices each time, like a saved filter.
- **Not a view picker.** There is no "Lanes / Board / List" control. There is the
  list/board switch and the sort, which already exist.
- **Not a change to what a project is.** Members, columns, goals, the task key and the
  agent policy are untouched.

## Build

Core first, then each platform renders it.

- **astrid-core.** A `project_view` rule beside `board_rows`:
  - the tasks of the resolved lists, each once, with the lists it is in that the viewer
    can see, the project's first;
  - kept by `filters::keeps` and ordered by `filters::sort_by_setting`, with `list` added
    as a sort that groups in the lists' saved order (a task in two lists appears in both
    groups, as "a card on two row lists is a card in both rows" does today);
  - columns from the project, through `board_cards::column_cards`;
  - where a new task goes, including the default list and its fallback (rule 7), and what
    a drop writes (rule 6).

  Contract: `contracts/fixtures/project-view.json`, plus the `list` sort in
  `filters.json`. `board_rows` stays as the grouped case and keeps its fixture.
- **Server.** `ProjectBoardView` gains the person's view mode, sort, filters and default
  list (additive, nullable columns; the same field names `UserListViewPreference` uses,
  plus `defaultListId`). Read and written
  through the existing `/api/v1/projects/{id}/board-rows` route or a sibling. No new
  table.
- **Web.** The project already opens in place of the list (`ProjectBoardHost`). It gains
  the list/board switch and Sort & Filters, and "sorted by List" replaces the lane board as
  a separate thing. Its list view is the list view (Jon, 2026-12-11, ADEV-822): the list's
  own rows and add-task box, with every list the task is in on each row, and it draws the
  project's tasks even before the core can answer rather than an empty page.
- **Mac.** As web: `MacProjectBoardView` becomes the grouped case of the one view.
- **iOS, Android.** The sidebar's project name opens the project view. List view first, as
  it is the phone's natural shape; board view with the existing column paging.
- **Windows.** As web, to the extent its board and sort surface exist.

## Decisions

All five were put to Jon on 2026-12-08, and he decided them the same day.

1. **Lanes are board view sorted by List.** No three-way view control.
2. **No hand-reordering in the flat board** (rule 6). No order is stored on the project.
3. **A new task in the flat views goes to the project's default list** (rule 7). The person
   can change it; the first list is the default. It is saved per person, like the rest of
   the view.
4. **A phone opens a project in list view**, with the automatic sort.
5. **Chips show every list the task is in that the viewer can see**, the project's first.

## Depends on

- ADEV-695: the board follows the list's sort and filters, including "in lists".
- ADEV-696 (bulk edit) is independent, and works here once both exist.

## Done when

- One fixture in astrid-core drives the project view on every platform.
- On a phone, tapping a project shows its tasks, in a list or a board.
- On web and Mac, a project sorted by List looks as the lane board does today.
- No platform has a view control that lists do not also have.
