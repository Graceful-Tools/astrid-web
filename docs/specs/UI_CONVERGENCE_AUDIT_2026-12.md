# UI convergence audit — web against iOS, December 2026

*Where astrid-web looks different from astrid-ios today, what each difference becomes, and the
three calls only Jon can make.*

**Task:** ADEV-824 (`ca070e20`). Jon, 2026-12-11: *"Web diverged from iOS. Do another UI audit and
let's try to identify decisions on how to converge and drive towards shared design system. I can
choose options on conflicts, but iOS is probably best."*
**Snapshot:** web `main` `156e542f`, astrid-ios `main` `fed6b594`, astrid-core `main` (register
DS1–DS41), all 2026-12-11. Every `file:line` refers to those revisions.
**Method:** three read-only passes over the source (list surfaces; board and project; details,
comments, settings and primitives), each checking the register's open web rows first and then
listing every difference a person would *see*. No screenshots were compared: a by-eye pass on a
phone and a desktop browser should follow the first two convergence tasks.

## How each difference is settled

The spec's rule 1 ([`DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md)) and Jon's standing call ("On
disagreement follow iOS", 2026-10-03) decide most rows without asking:

- **Follow iOS:** web adopts iOS's value. Decided (agent, 2026-12-11) for every row marked so
  below; Jon can override any of them.
- **Decided, with a reason:** web's choice and iOS's genuinely differ, or iOS and the Mac disagree,
  and one option is clearly better. Decided (agent, 2026-12-11), reason given, Jon can override.
- **Token first:** the value is not in astrid-core's `tokens.json` yet. It goes there first (rule
  2: a shared value is never restated), then web reads it.
- **Jon decides:** a product call with no option the rules pick. Three, in [§7](#7-jon-decides).

## 1. The register's open web rows, re-checked

| Row | Today on web | State |
|---|---|---|
| DS33 pill | `.board-status-pill` reads the `--astrid-pill-*` tokens (`styles/components.css:42-56`); the grey class string is gone | **closed**, the register should say so |
| DS37 header badge | `.board-header-badge` is the `bg-tertiary` capsule, no stroke, 4/8 (`components.css:303-308`) | **closed** |
| DS34 board column | Tokens in place (`components.css:316-405`). Two gaps: the wall is 6 where iOS and the tokens say 5 since ADEV-806 (`packages/astrid-design` is behind the core), and there is no five-abreast cap (`board-column.tsx:139`) | open: re-vendor, add the cap |
| DS35 board card | Padding is the token. The card's control sits 23 px from the column edge against iOS's 16, because iOS trims the leading padding (`BoardColumnGeometry.swift:27`) | open |
| DS36 empty column | Art size, bubble padding, min height from tokens. Layout differs (row B12) | mostly closed |
| DS38 initials | Task rows now draw the accent fill (`task-leading-control.tsx:190`) but not semibold, and show the first two letters of the name, not initials (`:191`). Comments and members still draw one letter on `bg-muted` (`components/ui/avatar.tsx:138`, `MessageBubble.tsx:60-64`) | open |
| DS39 header alignment | The desktop title sits about 144 px in (16 + 32 toggle + 16 + 64 picture + 16) against 62 / 41 (`MainContent.tsx:579-628`); the phone menu glyph is not centred over the checkboxes (`TaskManagerHeader.tsx:362`) | open, see L12 |
| DS40/41 board symbols | Hand-drawn glyphs (`board-column-symbol.tsx:26-80`), no lit lamp, glow or sand; no `testing` symbol (`lib/board-column-symbol.ts:19`) | open (web ADEV-497) |
| DS25 inks | Markdown links and mention, list and task chips are raw `text-blue-600 dark:text-blue-400` etc. (`lib/markdown.ts:38,67,73,79`) | open |
| DS28 agent | Comments and chat give an agent no styling: `isAgent` is computed and unused (`MessageBubble.tsx:118`) | open |
| DS5, DS7, DS9, DS19, DS24 | Hold | closed |

## 2. The primitives — the reason web reads as another product

| # | What | Web | iOS | Settled |
|---|---|---|---|---|
| P1 | Toggles | Checked fill is `bg-primary`, which here is `--astrid-text-primary`: black in light, white in dark (`components/ui/switch.tsx:14`, `app/globals.css:232`) | Accent (`.tint(Theme.accent)`) | **Follow iOS.** The single most visible difference |
| P2 | Primary button | Same `bg-primary`, so black / white, `rounded-lg` (`components/ui/button.tsx:8,12,23`) | Accent fill | **Follow iOS:** `accent` / `accent-hover` / `accent-text` (DS26 already sized them for a label) |
| P3 | Corner radius | `--radius` is 0.625rem, so `rounded-lg` is 10 everywhere shadcn draws (`globals.css:250`, `tailwind.config.ts:70`) | 8 / 12 (`radius.md` / `radius.lg`) | **Follow iOS:** derive `--radius` from `--astrid-radius-*` |
| P4 | Type scale | Off-token `body` 15, `caption` 13, `title` 24 beside the token sizes (`tailwind.config.ts:58-63`) | `type.comfortable.*` | **Follow iOS:** retire the three off-token sizes |
| P5 | Font family | Inter (`app/[locale]/layout.tsx:3,39`) | SF Pro (the system font) | **Jon decides** (§7, J1). No font token exists |
| P6 | Error toast | A 4 px bar along the bottom edge (`components/ui/toast.tsx:37-41`) | Floating banner, radius 10, `error` fill, icon, text, close, max 520 (`AppErrorBanner.swift:16-28`) | **Token first** (toast), then follow iOS |
| P7 | Actions-menu glyph | Vertical ⋮ `MoreVertical`, share as `Share2` nodes (`TaskActionMenu.tsx:113-185`) | Horizontal ⋯ `ellipsis`, share as the box-and-arrow | **Follow iOS** (lucide `MoreHorizontal`, `Share`) |

## 3. The task list

| # | What | Web | iOS | Settled |
|---|---|---|---|---|
| L1 | Row title | 16 regular (`task-row-content.tsx:94`) | 19 medium (`TaskRowView.swift:159`) | **Follow iOS:** the existing `type.<density>.row-title` (19/500, 14/500 compact) |
| L2 | Metadata size | 12 (`task-row-content.tsx:122,141,152`) | 15 (`TaskRowView.swift:247`) | **Token first:** add `type.comfortable.row-meta` (compact has 11) |
| L3 | Title-to-metadata gap | 4 | 6 | **Token first** (`layout.<density>.row-meta-gap`) |
| L4 | Row padding | 12/8 desktop, 16/16 phone (`components.css:264,916`) | 16/14 | **Follow iOS:** `layout.<density>.row-padding-*` already exists |
| L5 | Row shadow | `shadow-sm` on every row (`components.css:269-271`) | None, a hairline only | **Follow iOS** (the 1 px border stays, DS20) |
| L6 | Selected row fill | `bg-selected` light blue / navy (`TaskRow.tsx:242`) | Dark `surface-hover`, Ocean `surface` | **Follow iOS** for Dark and Ocean |
| L7 | Completed row | Gains `bg-hover` (`TaskRow.tsx:240`) | Fill unchanged, title struck and muted | **Follow iOS** (DS18) |
| L8 | List chip | Radius 4, list colour at 15 %, no border (`task-row-content.tsx:152`) | Radius 12, 10/4, `bg-secondary`, 1 px border (`TaskRowView.swift:298-305`); the Mac's is a borderless capsule, 7/2 | **Decided: iOS's** (touch is the comfortable reference; the Mac's is its compact form). **Token first** (`chip`) so the Mac and web stop typing it out |
| L9 | Label chip | Filled in the label colour (`:141`) | The neutral chip, the tag glyph in the label colour | **Follow iOS** |
| L10 | Chip count | Desktop shows every chip (`:149`) | Two, then "+N", on iOS and the Mac | **Follow iOS** |
| L11 | Phone list header | Flat bar, 16/500 title (`TaskManagerHeader.tsx:182,203`) | Floating card (`radius.lg`, inset 8, light shadow), `headline` 17/600 (`TaskListView.swift:441-549`) | **Follow iOS** |
| L12 | Desktop list header | 64 px picture, 24/600 title, description (`MainContent.tsx:600-636`) | No picture, `headline` | **Decided: the Windows answer to DS39.** The list picture shrinks into the leading control's column, centred over the checkboxes; the title starts at the text column; the description stays under it (desktop has the room, and iOS loses nothing). Title at `title3` 22/600 on desktop |
| L13 | Quick-add field | `bg-tertiary`, no border (`quick-add.tsx:351-355`) | `input-bg`, 1 px `input-border`, `radius.md`, 13/12 | **Follow iOS** |
| L14 | Quick-add button | Solid accent square with an optional "Add task" label (`quick-add.tsx:412-423`) | `plus.circle.fill` in the accent; a mic while the field is empty | **Decided:** follow iOS on a phone; keep the labelled button on a wide desktop column, where it is a platform addition (rule 3). The mic is J3 |
| L15 | Quick-add assignee | 24 px face inside the 34 frame (`quick-add.tsx:333`) | The face fills the square, as web's own rows already do | **Follow iOS** |
| L16 | Quick-add placeholder | Per list (`quick-add.tsx:274,347`) | One fixed string | **Decided: web's.** It is copy that helps; filed for iOS to adopt rather than web to lose |
| L17 | Empty list | Art a third of the width, top-aligned, a bouncing "add a task" arrow on phones (`astrid-empty-state.tsx:106-135`) | `empty-art` 160/96, centred, 12 apart, no arrow | **Follow iOS**, arrow included (it also shows in Done, which has no add field) |

## 4. The sidebar

| # | What | Web | iOS | Settled |
|---|---|---|---|---|
| S1 | List icon | 20 px round picture (`ListItem.tsx:124`) | 12 colour dot or picture in a 28.8 column (`ListRowView.swift:86`) | **Follow iOS** |
| S2 | List name | Secondary until selected, then medium (`ListItem.tsx:98`) | Always primary, weight never changes | **Follow iOS** |
| S3 | Count badge | 11 px `count-bg`; My Tasks a different square badge (`ListItem.tsx:146`, `LeftSidebar.tsx:310`) | `callout`, secondary, `bg-tertiary` capsule, one style | **Follow iOS** (DS37's badge) |
| S4 | My Tasks selected | Solid `bg-brand` with white text (`LeftSidebar.tsx:303`) | `bg-selected` like every row | **Follow iOS** |
| S5 | My Tasks row | Text and count | Accent dot, muted filter glyph, count | **Follow iOS** |
| S6 | Section headers | 11 px, 50 % opacity, mixed case (`LeftSidebar.tsx:318…`) | `caption1`, secondary, upper case | **Follow iOS** |
| S7 | Account bar | 28 rounded square, first letter, gear inside the button (`LeftSidebar.tsx:532`) | 40 circle with initials, gear its own button | **Follow iOS** |

## 5. Task details, comments and chat

| # | What | Web | iOS | Settled |
|---|---|---|---|---|
| D1 | Section order | Fields, subtasks, attachments, comments (`task-detail.tsx:1360-1379`) | Fields, description, attachments, parent, subtasks, comments | **Follow iOS** |
| D2 | Who rows | Created by, then Assignee (`TaskFieldEditors.tsx:350,368`) | Assignee first | **Follow iOS** |
| D3 | Description | Icon-column row with `FileText` | Full width, no icon, dividers above and under | **Follow iOS** |
| D4 | Title | 16 regular (`TaskHeader.tsx:156`) | 19 medium | **Follow iOS** (`row-title`) |
| D5 | Header bar | None, removed on purpose (cc76307c, `TaskHeader.tsx:91`) | Centred "Task Details" bar | **Decided: web's** on a docked panel (DS7 already frames it; the room went to the description). A phone's pushed view (DS30) follows iOS |
| D6 | Extra menu items | Copy ID, Status, Reopen, Debug beside iOS's | Copy, Share, close reason, Delete | **Decided: keep web's**, a platform addition |
| D7 | Icons | `User`, `Maximize2` | `person.crop.circle`, the diagonal arrows | **Follow iOS** (nearest lucide) |
| C1 | Comment text | 14, secondary (`MessageBubble.tsx:190`) | `body` 17, primary | **Follow iOS** (`type.comfortable.body`, `text-primary`) |
| C2 | Bubble radius | 10 (P3) | 8 | Follows from P3 |
| C3 | Bubble fills | Per-theme choices that differ from iOS's in all three themes | iOS's | **Token first:** `bubble-mine` / `bubble-other` |
| C4 | Avatar | Bottom-aligned, one grey letter | Centred, accent initials | **Follow iOS** (DS38). iOS's own chat draws a 20 % accent tint: DS38 already rules that out-of-scope only for the *sender mark*; settle it in DS38's row |
| C5 | Agent messages | Plain | `agent-bubble`, `agent-ink` name, sparkles badge (`ChatMessageBubble.swift:105-146`) | **Follow iOS** (DS28) |
| C6 | Mentions and links | Fixed blue | Agent in `agent-ink`, people in the accent ink, tasks green when done (`AutocompleteSupport.swift:41-43`) | **Follow iOS** (DS25) |
| C7 | Timestamp | "date at time" | "h:mm a" today, "MMM d, h:mm a" this year | **Follow iOS**; the format belongs in the core's string catalog |
| C8 | Composer | Full-width bar, borderless pill field at 14, filled send circle (`CommentInputBar.tsx:217`, `RichTextInput.tsx:502-527`) | Floating card (`radius.lg`, inset 8), bordered field at 17, bare `paperplane.fill` | **Follow iOS** |
| C9 | Empty composer slot | A timer button | A mic | **Jon decides** (J3) |

## 6. Board and project

| # | What | Web | iOS | Settled |
|---|---|---|---|---|
| B1 | Header divider, column outline, add-field divider | All three drawn (`board-column.tsx:138,146`, `board-column-quick-add.tsx:28`) | None | **Follow iOS** |
| B2 | Card shadow, min height, press scale | `shadow-sm`, `row-min-height`, a typed 0.95 (`components.css:271-298`) | None, none, none | **Follow iOS** |
| B3 | Column title | 14 semibold | iOS `headline` primary; the Mac `headline` secondary | **Decided: iOS's** (primary). A column name is content, not chrome |
| B4 | Header symbol | 20 at both densities | 24 / 17 | **Token first** (comfortable symbol size; compact is `leading-control` 17) |
| B5 | Done's description | "Complete — congrats!" (`lib/board-column-labels.ts:24`) | Hidden on Done (DS34 says so) | **Follow iOS** |
| B6 | Description on desktop | Inline | The Mac: a tooltip | **Decided: web's** inline; it costs one line and is how a person learns a column |
| B7 | Done-since trigger | No chevron, no check on the current choice | Chevron, check | **Follow iOS** |
| B8 | Drop affordance | None at all | iOS: a 3 accent ring and an insertion capsule; the Mac: a 15 % accent wash | **Decided: iOS's**; web has nothing, so it adds the reference. **Token first** for the ring width |
| B9 | Card selection | The DS5 outline at 55 % | Solid accent 2.5 | Already decided (DS5, Jon 2026-11-10): web is right, iOS is open (astrid-ios ADEV-163) |
| B10 | Virtualised card gap | Typed 8 (`board-column.tsx:63`) | `board-card-gap` 6 | **Follow iOS** |
| B11 | Board edge on touch | 16 | 8 | **Token first** (`layout.comfortable.board-padding`) |
| B12 | Empty column | Top-aligned, 16 apart, bubble shadow, arrow hint, shown while dragging | Centred, 12, no shadow, no hint, hidden under a dragged card | **Follow iOS** |
| B13 | View toggle, wide | Labelled two-way segment (`TaskViewToggle.tsx:105`) | iPad: the rotator icon; the Mac: a toolbar picker | **Decided: the Mac's** (labelled) on a pointer desktop, the rotator on touch |
| B14 | Compact header slot | Comfortable 34 and row gap at both densities (`components.css:366,373`) | The Mac: compact 17 + 8 | **Follow iOS** |
| B15 | Project header | Its own toolbar (`ProjectBoard.tsx:308-405`) | One header line | Owned by ADEV-832 |

## 7. Jon decides

**J1. Font family.** Web draws Inter; iOS and the Mac draw the system font (SF), and there is no
font token. *Recommended:* a `type.family` token holding the system stack (`-apple-system,
BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", Roboto, sans-serif`), so every client draws its
platform's font and web on a Mac looks like the Mac app; drop Inter. *Alternative:* Inter
everywhere, which means bundling it on iOS, Android and Windows. The change is visible on every web
screen, which is why it is asked rather than decided.

**J2. Settings structure.** Web has a hub of tiled cards with descriptions (`SettingsHub.tsx:140-180`);
iOS has a grouped list (Profile, Sync, Features, Preferences, Contacts, Outbox, Account, About…)
with plain labels (`SettingsView.swift:36-296`). *Recommended:* iOS's groups, names and order
everywhere, drawn as a grouped list on a phone and kept as cards on a wide desktop (a platform
layout, not a different structure). *Alternative:* the grouped list everywhere.

**J3. The empty slot in the comment composer and quick add.** Web puts a timer there; iOS puts a
mic (voice input). *Recommended:* the mic, as iOS does, where the browser offers speech input,
with the timer moved into the task's ⋯ menu. *Alternative:* keep the timer on web, which leaves the
same slot doing two different things.

## 8. Work filed from this audit

Each a task on the Astrid Web To-do, Ready, linked back to ADEV-824, worked in this order:

1. **Primitives on the accent** (P1–P4, P7): toggles, primary buttons, `--radius`, the off-token
   sizes. Smallest change, largest effect.
2. **Task list rows and header from the tokens** (L1, L4–L11, L13, L15, L17, DS38 rows).
3. **Sidebar** (S1–S7).
4. **Task details, comments and chat** (D1–D4, D7, C1, C4–C8, DS25, DS28, DS38 in comments).
5. **Board leftovers** (DS34 re-vendor and cap, DS35 inset, B1, B2, B5, B7, B10, B12, B14).
6. **astrid-core: the missing tokens** (L2, L3, L8, C3, P6, B4, B8, B11, J1 once decided), worked in
   astrid-core and re-vendored here.

DS39/L12 joins task 2; DS40/41 stays with ADEV-497; B15 with ADEV-832. iOS's half (L16's
placeholder, B9's outline) goes on the iOS board.
