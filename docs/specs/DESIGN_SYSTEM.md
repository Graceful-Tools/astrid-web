# Spec: the Astrid design system

*Spec of record for how Astrid looks on every client: iOS, Mac, web, Android, Windows and
VS Code.*

Status: **decided, partly built.** The token source, its generator and its checks are in
astrid-core. Web reads its theme colours and priority colours from the vendored copy. The
other clients adopt through the tasks on their boards; what each still differs on is the
register in astrid-core's
[`design/README.md`](https://github.com/Graceful-Tools/astrid-core/blob/main/design/README.md).
Where web itself still differs from iOS, row by row and with what each becomes, is
[`UI_CONVERGENCE_AUDIT_2026-12.md`](./UI_CONVERGENCE_AUDIT_2026-12.md) (ADEV-824).

> The ask, in Jon's words (2026-11-10): *"Use the iOS and Mac app as the basis and define a
> design system that helps drive the design consistency similar to how the astrid-core
> drives consistency of data, logic."*

---

## The problem this ends

Behaviour has one source. Web's rules generate fixtures, astrid-core replays them, the
clients pin the core, and disagreements are numbered. Appearance had none. Android copied
`Theme.swift`, Windows copied this repo's theme stylesheets, this repo had three colours
for medium priority, and each copy was kept alike by a comment saying "matches iOS".
Nothing failed when one moved.

## How it works

One file, astrid-core's `design/tokens.json`, holds the values. `cargo xtask gen-design`
writes each platform's own kind of resource from it. A client vendors the generated file
at a named revision and never edits it.

```
astrid-ios (iOS + Mac)  ── the reference: a design change starts here
        │
        ▼
astrid-core  design/tokens.json ──▶ cargo xtask gen-design ──▶ design/generated/
             design/assets/ ────┘                                ├─ web/astrid-tokens.css
             (checkbox, agent marks,                             ├─ web/checkbox-art.json
              manifest.json)                                     ├─ apple/AstridTokens.swift
                                                                 ├─ apple/AstridDesign.xcassets
                                                                 ├─ android/drawable/
                                                                 ├─ windows/AstridCheckbox.xaml
                                                                 └─ tokens.resolved.json
        │ vendored at a revision, checked in each client's gate
        ▼
astrid-web  packages/astrid-design/        astrid-ios, astrid-android, astrid-windows: as adopted
```

Nothing is linked into the core at run time. The core decides which theme is chosen
(`astrid_rules::theme`) and what a row draws (the leading control, the board columns).
The tokens decide what that looks like.

## What is in it

| Layer | Holds | Notes |
|---|---|---|
| **Brand** | accent, accent hover, text on accent, the accent as text (`accent-ink`, and `accent-ink-dark` for dark themes) | A partner build replaces these in every theme at once. On web they arrive as `--brand-*-rgb`; web works a partner's two inks out from its one accent (`lib/brand/css-vars.ts`). |
| **Themes** | every surface, border, text, status, input, button and priority colour, per theme | `light`, `dark`, `ocean`. Each theme answers for the same names. |
| **Palettes** | the eight list colours, the five trade-off ratings | Choices, not brand values. |
| **Scales** | spacing 2-48, radius 6/8/12/16, three shadows | Already equal on iOS, Android and Windows. |
| **Type** | sizes and weights, per density | `comfortable` for touch, `compact` for pointer-driven desktops. |
| **Motion** | hover, press, fast, medium, panel, drawer, and three springs | The Mac's values, iOS's springs, and the two curves the web already animates with. |
| **Sizes** | shared control sizes per density, the repeat-frame scale, hit target, hairline | |
| **Layout** | row height, padding and radius, the detail icon column, subtask indent, breakpoints, per density | The rules that keep things aligned. |
| **States** | disabled and completed opacity, press scale, the drawer's geometry | |

## Rules

1. **iOS and Mac are the reference.** A design change is made there first, then in
   `tokens.json`, then each client re-vendors. Where another client was right, the
   register says so and the tokens take that value; iOS then follows. Three are recorded
   today: Ocean's darker text (web, AWTD-1496), the repeat frame around someone else's
   photo (web, AWTD-1571) and a darker or lighter shade for a status or brand colour drawn
   as text (web, AWTD-1575; register DS25). One value was decided in the tokens for every
   client at once: the accent and the error red were darkened so a button's label reads
   (Jon, 2026-11-11; register DS26).
2. **A shared value is never restated.** Not as a literal in a view, not as a second
   table. In this repo: `var(--astrid-*)` in CSS, `lib/design/priority.ts` for priority,
   `lib/design/tokens.ts` where CSS cannot reach.
3. **A platform may add, not change.** It may add a token only it needs, pick the
   density that fits its input, and use a native control where the toolkit has one. It
   may not give a shared token a different number. A difference is either a numbered row
   in the register or a bug.
4. **The core decides what, the tokens decide how.** No client works out for itself
   which control a row leads with; no client works out for itself what colour it is.
5. **VS Code is the stated exception.** It takes the editor's colours and only the
   product meanings: priority order, overdue, glyphs, copy.

## Theming

A theme is data: an entry under `themes` with its appearance and the theme it extends,
restating only what differs. Adding one is that entry plus its name in
`astrid_rules::theme::Theme`. The generator refuses:

- a theme the core cannot name, or a core theme with no colours;
- a colour name that one theme defines and another lacks;
- body text under 4.5:1 on the theme's own page;
- an ink (`accent-ink`, `error-ink` …) under 4.5:1 on the theme's card, on `bg-secondary`
  or on its own wash.

The brand accent is separate from the theme, so a partner's colour and a new theme do
not multiply. A theme a partner wants for itself is still an entry in the same file.

## Component specs

What each shared component looks like, in tokens. The core says which one to draw.

### Priority

Four values, one colour each: `priority-none`, `priority-low` (the brand accent; in Dark
its lighter shade, because the accent that carries a white label is 2.84:1 on a dark
card, register DS26), `priority-medium`, `priority-high`. Glyphs `○ ! !! !!!`. The same colour in the row, the
pickers, filters and headers.

### Leading control

[PRODUCT_CONTRACT.md §4](../PRODUCT_CONTRACT.md) decides the mark. Its look:

- A square of `size.leading-control`, radius `lg`, a 2 pt border in the priority colour.
- **A repeating task wears the repeat arrows.** Your own checkbox is the arrows. Someone
  else's photo and the unassigned mark keep the square's size and shape, and the arrows
  are drawn as its border in place of the priority outline, in the priority colour:
  `repeat-frame-scale` (1.0) × the square, the photo or "U" inside at
  `repeat-frame-inner-scale` (1.0), so a repeating task's face is as big as every other
  face in the column (register DS6; iOS AITD-612, web AWTD-1579).

### Selection

The selected row and anything that belongs to it wear one outline, the Mac's (Jon,
2026-11-10): the accent at `state.selection-outline-opacity` (55%),
`size.selection-outline` wide (1.5 where there is a pointer, 2.5 on touch), drawn inside
the edge so selecting moves nothing. No glow and no heavier shadow. Web defines it once
(`--selection-outline-*` in `styles/components.css`) for the row, the pane and its arrow.
The accent as a line is `border-focus`: the accent in Light and Ocean, its lighter shade
in Dark (register DS26), so that is the colour the outline reads.

### Task details panel

Where the list and the details share the screen, the details **open out of the selected
row**:

- the panel wears the same selection outline as the row, so the two read as one object;
- an arrow on the panel's leading edge points at the row and follows it over
  `motion.fast`;
- the panel enters and leaves over `motion.panel`.

The Mac and the web do this today. It belongs wherever the list and the details share
the screen: iPad, Windows, and two-pane Android (tablets, foldables and dual-screen
devices). A phone's single pane does not get it (Jon, 2026-11-10; register DS7).

**On web the panel is one width in every view** (ADEV-1281): the list with or without
messages, a board and a project. That is the width it has over the messages column beside a
list, from 350 to 500 (`taskDetailsWidth`, `components/TaskManager/task-pane-position.ts`).

**When the open task's card changes column** (completed into Done, marked to-do out of Done,
or a status set from the details) on a board, the details follow it (ADEV-175, ADEV-177):

1. scroll the board horizontally so the column it moved into is in view on the side the card
   was opened on, clear of the panel (a panel on the card's right wants the column at the
   board's left edge; a panel on the left wants it at the right edge);
2. scroll that column to the card;
3. re-dock the panel beside the card there. The side is decided again by core
   `calloutPlacement`, so the arrow points at the moved card.

A different task opening is not a move: only the same task changing column is. iOS and Mac:
`BoardCardCallout.moved` / `scrollEdge`, `SelectedRowReporter.reanchorOpenedCard`. Web:
`components/TaskManager/BoardTaskCallout.tsx`. Windows and Android follow the same rule.

## Layout and alignment

The rules the iOS and Mac apps already state or test, as `layout` and `size` tokens. A
rule is the sentence; the numbers differ by density and only by density.

| Rule | Comfortable (touch) | Compact (pointer) |
|---|---|---|
| **Field content starts under the title.** In task details, the icon column is as wide as the title's leading control and its gap. | 62 (16 + 34 + 12) | 29 (19 + 10) |
| A row is never shorter than its title, its meta line and its padding. | 76 | 52 |
| Row padding, and the gap between the leading control and the text. | 16 × 14, gap 12 | 12 × 9, gap 12 |
| A subtask indents by one step per depth, four deep at most. | 16 | 16 |
| Anything tappable is at least the hit target. | 44 | the row |
| Corner radius by kind: row, board card, board column, details panel. | 8, 8, 12, 16 | 8, 6, 8, 14 |
| A hairline is half a point. | 0.5 | 0.5 |
| Three columns from 1100 wide, measured on the window. | — | 1100 |
| Triggers size to their content; an unset field is an affordance to add one; one label per row. | [PRODUCT_CONTRACT §3](../PRODUCT_CONTRACT.md) | same |

Web follows all of these since AWTD-1617. Its corner radii and row height are the tokens'
by kind and density (`--row-radius`, `--board-card-radius`, `--board-column-radius`,
`--detail-panel-radius`, `--row-min-height` in `styles/components.css`; DS13, DS14). Web has
no density setting: compact where there is a pointer, comfortable on touch, the same rule
the selection outline follows. The detail icon column is the token's 62 (16 + 34 + `gap-row-gap`, DS11)
and a subtask indents `layout.subtask-indent` per depth (`lib/design/subtask-indent.ts`,
DS12), both since AWTD-1617. Its `border` is the hairline (DS20, AWTD-1617):
`--hairline-width` in `styles/components.css`, the token on a high-density screen and
1px where half a pixel cannot be drawn. The leading control
itself is the token's 34 (`w-leading-control h-leading-control`, or
`LEADING_CONTROL_SIZE` where a number is needed), so the icon column is 16 + 34 + 12.

## Motion

Every animation names a `motion` token. A platform with springs uses the spring form and
a platform with curves the duration and curve; they are the same interaction.

| Interaction | Token |
|---|---|
| Pointer over a row or control | `hover` (100 ms ease-out) |
| Press | `press` (100 ms), to `state.press-scale` (0.98) |
| Small toggles, the details arrow following its row, drop targets | `fast` (150 ms ease-out) |
| Rows inserted, removed or reordered; switching list, board and chat; switching theme | `medium` (220 ms ease-in-out) |
| Expand and collapse; the checkbox | `spring` (280 ms, damping 0.85) |
| Task details opening and closing | `panel` (300 ms ease-out) or `panel-spring` (340 ms, 0.85) |
| The sidebar drawer | `drawer` (300 ms) or `drawer-spring` (250 ms, 0.85); the sidebar rises from 0.95 scale and 0.8 opacity, and the drawer is 85% of the screen |

**Completing a task** is the Mac's motion and iOS's haptic together (Jon, 2026-11-10): the
checkbox pops to `state.complete-pop-scale` (1.28) on `spring`, and the device taps back
where it can. Reopening does neither.

Two things are not done, and the register says so:

- **Reduced motion** (DS17). Every operating system has a setting for people who are
  made unwell by movement on screen. An app that honours it swaps a slide or a pop for a
  fade or nothing. Web honours it everywhere since AWTD-1617: under
  `prefers-reduced-motion: reduce`, `styles/components.css` stops every transition and
  animation (a spinner keeps turning), and a smooth scroll started from script jumps
  (`scrollBehavior()` in `lib/design/reduced-motion.ts`). The other clients still play
  every animation.
- **Web reads them everywhere** (DS15). No stylesheet or component writes a duration
  out (AWTD-1616); the empty state's entrance, which was `duration-500`, is now
  `duration-panel`. iOS writes several springs out still.

### Motion on web

A stylesheet names the token's custom properties; a component names the Tailwind utility
bound to the same token (`lib/design/tailwind-theme.ts`). A written-out duration is a
count in the ratchet.

| Token | In CSS | In a class |
|---|---|---|
| `hover` | `var(--astrid-motion-hover-duration) var(--astrid-motion-hover-ease)` | `duration-hover ease-hover` |
| `press` | `var(--astrid-motion-press-duration) var(--astrid-motion-press-ease)` | `duration-press ease-press` |
| `fast` | `var(--astrid-motion-fast-duration) var(--astrid-motion-fast-ease)` | `duration-fast ease-fast` |
| `medium` | `var(--astrid-motion-medium-duration) var(--astrid-motion-medium-ease)` | `duration-medium ease-medium` |
| `spring` | `var(--astrid-motion-spring-duration) var(--motion-spring-ease)` | `duration-spring` |
| `panel` | `var(--astrid-motion-panel-duration) var(--astrid-motion-panel-ease)` | `duration-panel ease-panel` |
| `drawer` | `var(--ios-drawer-duration) var(--ios-drawer-ease)`: the drawer curve, but on web the `medium` duration (220ms), since Jon asked for a faster left nav (ADEV-809) | `duration-drawer ease-drawer` |

CSS has no spring, so `--motion-spring-ease` (`styles/components.css`) is the one curve
that overshoots and settles; it stands in for the tokens' damping. The spring forms of
`panel` and `drawer` are for platforms with springs; web uses their curve forms.

What a written-out value becomes:

| Written out | Token | Because |
|---|---|---|
| `duration-75`, `duration-100`, `0.1s` on a hover or a colour change | `hover` | pointer over a row or control |
| `0.06s`, `0.08s`, `0.1s` on a press, `active:scale-95` timing | `press` | press, to `state.press-scale` |
| `duration-150`, `0.15s`; the details arrow's `duration-75` | `fast` | small toggles, the arrow following its row, drop targets |
| `duration-200`, `0.2s`, `transition-theme` | `medium` | rows moving, switching list, board and chat, switching theme |
| `0.2s` on an accordion, `0.28s`, anything that expands or pops | `spring` | expand and collapse, the checkbox |
| `duration-300`, `0.3s`, `0.35s` on the details panel or a sliding pane | `panel` | task details opening and closing |
| `0.3s` on the sidebar drawer | `drawer` | the sidebar drawer |
| `duration-500` and longer, a spinner, a skeleton pulse | none | not an interaction in the table; say so in the change that keeps it |

Three things moved when the stylesheets adopted these, because the token differs from
what was written: a row's hover tint takes 100 ms, not 200; the phone's details panel
slides for 300 ms on ease-out, not 350 on a hand-made curve (the code that waits for it
reads `motion.panel` too); and the details arrow follows its row over 150 ms, not 75.

### Sizes and small type on web

A component names a size by its scale step, never as `w-[37px]` (the arbitrary-sizes count
in the ratchet). AWTD-1615 moved 91 of them:

| Written out | In a class | Reads |
|---|---|---|
| `text-[10px]`, `text-[11px]`, `text-[0.6875rem]` | `text-caption2` | `type.comfortable.caption2` (11, the smallest size in the tokens, as on iOS) |
| `text-[0.8rem]` | `text-footnote` | `type.comfortable.footnote` (13) |
| `min-h-[44px]`, `min-w-[44px]` | `min-h-hit-target`, `min-w-hit-target` | `size.comfortable.hit-target` |
| a second pane's `min-w-[280px]`, the notifications popover's `w-[22rem]` | `min-w-pane-min`, `w-popover-wide` | `--pane-min-width`, `--popover-wide-width`, web-only and named once in `styles/components.css` |
| any other px or rem | the nearest spacing step (`min-h-24`, `h-56` …), ties rounding up | the spacing scale |

The speech bubble's tail is one shape (`.speech-bubble-tail`, drawn by
`components/ui/speech-bubble-tail.tsx`). Five are still written out: the sign-in skeleton's
88 (the logo it stands in for is 88), the calendar's 3 px focus ring (an outline width) and
the board column header's 4.5 rem (board layout, register DS14).

## Layers and scrims

What is in front of what is a shared value like any other, and web had fifteen different ones
(ADEV-161). Two rules:

| Use | Class |
|---|---|
| Stacking inside one component: a sticky header over its rows, a badge over its icon | Tailwind's own `z-0`, `z-10` … `z-50` |
| A full-screen modal's scrim (List Settings, a lazy panel) | `z-modal` |
| The card on that scrim | `z-modal-card` |
| Anything that opens over a modal: its menus, selects, popovers, a confirm | `z-above-modal` |
| The dimming behind a modal | `bg-black/50`, one strength, so two stacked scrims are predictable. The dialog primitive's own is `bg-black/80`, alone on the page. The tokens have no scrim colour yet |

The names are `tokenLayers` in `lib/design/tailwind-theme.ts`, and the class
merger (`lib/utils.ts`) knows them, so `z-above-modal` overrides a primitive's `z-50`. A value
written out (`z-[9999]`) is counted by the ratchet. A layer that has no name yet gets one there
first.

A scrim is not drawn by hand. A confirm is `ConfirmDialog` (`components/ui/confirm-dialog.tsx`)
and a dialog with fields is `components/ui/dialog.tsx`: they bring the focus trap, Escape and the
return of focus that a `fixed inset-0` div does not. These are web's names for now; the other
clients' toolkits layer natively, so nothing here is in `tokens.json`.

## States

| State | Rule |
|---|---|
| Disabled | `state.disabled-opacity` (0.5) |
| Completed | title struck through in muted text; the mark at `state.completed-mark-opacity` (0.5). The row itself is not dimmed (web since AWTD-1617, DS18) |
| Selected | the selection outline; no fill change, no glow |
| Hover | the theme's hover surface |
| Row title | wraps without limit by default, as on iOS. An appearance setting, "Task titles", chooses wrap, two lines or one on every client, and is kept per machine like the theme (Jon, 2026-11-10; DS19). Web: `lib/design/row-title.ts` |

## Markdown

Descriptions, comments and chat draw the same markdown on every client; what it parses to
is the core's (`markdown.json`), and what is recognised as a Decision or a trade-off grid is
[PRODUCT_CONTRACT §8](../PRODUCT_CONTRACT.md) and [DECISIONS.md](../DECISIONS.md). This is
how it looks.

| Element | Rule |
|---|---|
| Links | the accent |
| Inline code and code blocks | a neutral wash behind monospace, radius `sm` or smaller |
| Blockquote | a `markdown.blockquote-bar` (3) bar in the hover border colour |
| Rule and table borders | the hover border colour, so they follow the theme |
| Task list | the checkbox replaces the bullet |
| **Trade-off grid** | each rated cell sits on its rating's fill (`palette.tradeoff`, worst to best: dark red, light red, yellow, light green, dark green) with that fill's text colour (`palette.tradeoff-text`: white on the two dark fills). The same five in every theme. Cells are `tradeoff-cell-min` to `tradeoff-cell-max` wide (84-150), separated by `tradeoff-gap` instead of grid lines, with radius `tradeoff-cell-radius`. The key under the grid shows a `tradeoff-swatch` square per rating used, named in words. The traffic-light emoji (🔴 🟡 🟢) are the same poor, mixed and good ratings and draw on the same fills |
| **Decision card** | radius `decision-card-radius` (10), a `decision-badge` (24) circle with the option's number in the accent, a 1 pt border that becomes 2 pt in the accent when chosen; cards that can no longer be chosen dim to `state.disabled-opacity` |

Web reads the rating fills and text, the grid's gap, cell widths and radius, the key's
swatch, and the card's radius and number badge from the tokens (`app/globals.css`; DS23,
AWTD-1617). Headings h1 to h4 read `type.comfortable.markdown-h1` to `-h4` (28 / 22 / 17 / 17,
semibold; DS24, AWTD-1625); h5 and h6 stay at 14 px.

### Pill

One capsule for a board status, the completed-on date, a column's count and the
Done-since trigger (register DS33; iOS is the reference). The values are the `pill`
tokens:

- the fill is the meaning's colour at `pill.fill-opacity` (15%), over the surface the
  pill sits on;
- the stroke is the same colour at `pill.stroke-opacity` (40%), `pill.stroke-width` wide;
- padding is `pill.padding-x` across and `pill.padding-y` down, the radius a capsule,
  the type `caption1`;
- **the label is the meaning's ink** (`pill.<state>.ink`), which the generator holds to
  4.5:1 on the pill's own wash.

Board state to meaning: Inbox `error`, Waiting `warning`, Ready `success`, Doing `info`,
Done `accent`. The completed-on pill wears Done's. A column's count and the Done-since
trigger have no meaning: they wear the header badge instead (Board column, register DS37).
On web that is `Pill`'s `neutral` tone.

On web it is `Pill` in `components/ui/pill.tsx`, which wears `.board-status-pill`
(`styles/components.css`). A capsule is not written out as classes.

### Board column

Taken from iOS's `BoardColumnView` and the Mac's `MacBoardView` (ADEV-154, register DS34).
The numbers are `layout.<density>.board-*`:

| | Comfortable (touch) | Compact (pointer) |
|---|---|---|
| Column width | share the board, none under `board-column-min-width` 300, at most five abreast | share the board, none under 250 |
| Between columns | `board-column-gap` 16 | 12, inside a `board-padding` 16 inset |
| Header padding | 12 across, 12 above, 8 below | 10 across, 10 above, 8 below |
| Body padding | 4 across, 8 down, no side walls (`board-column-wall` 0 since ADEV-864) | 10 across, none down |
| Between cards | `board-card-gap` 6 | 8 |
| Radius | `board-column-radius` 12 | 8 |

- **Comfortable is a frame and a well.** The column's frame (the card surface) shows as
  the header strip, a 6 wall each side and the foot; the cards sit in a recessed well
  inside it, one tier down, so a card reads against the well and the well against the
  frame. Compact is one surface.
- **The header** is the column's name in `headline` and its count on the trailing edge
  (the header badge, below). Under it, the column's description, muted, two lines at
  most, on every column but Done. In a wide window with a mouse it is the title's tooltip
  instead, as on the Mac, and the header is one line (ADEV-1128).
- **Done's header** is the Done-since control in place of the count: the header badge
  reading "15 ✓ This week" with a chevron. The badge is the button; it opens the period
  menu (Jon, 2026-11-20).
- **The header badge** is one capsule for the count and the Done-since trigger: `caption1`,
  `text-secondary`, a `bg-tertiary` fill and no stroke, 8 across and 4 down (iOS
  `BoardHeaderBadge`, register DS37).
- **Web** reads these numbers as the `--board-*` custom properties in `styles/components.css`,
  compact with a pointer and comfortable on touch (ADEV-171), and one `BoardColumn`
  (`components/board-column.tsx`) serves the list board and the project board (ADEV-156).
  Still different from iOS: Done shows its description, the Done-since badge has no chevron,
  and the column name is 14 px semibold rather than `headline`.

### Board card

From iOS's `BoardTaskCardView` (register DS35):

- The task row's content, drawn as a card: radius `board-card-radius` (8 comfortable, 6
  compact), padding `board-card-padding-x` × `-y` (10 × 12, and 8 × 8 compact). The well
  already insets the card, so it pads less than a list row.
- The card surface with a `size.hairline` stroke in `border`. Selected, it wears the DS5
  outline instead.
- **One chrome.** The card draws the background and border; the row inside it draws
  neither, so there is never a frame inside a frame.
- Titles wrap: a card has no detail panel beside it to make room for.
- The leading control picks the task's board status instead of completing it outright
  (task f9d7ed42; iOS and Mac). Web differs: your own card's checkbox completes, and someone
  else's card opens the options sheet (PRODUCT_CONTRACT §4). A Done card shows its
  completed-on day as the Done pill (see Pill).

### "Mark as done" row

The completion row of every quick changer, on the card, the list row and the task details
(iOS `MarkDoneQuickSetRow`, ADEV-146/148/152; web `components/mark-done-quick-set-row.tsx`,
ADEV-158). On iOS it is the last row; on web it sits between the board state and the assignee.

- The task row's own checkbox at the row's size (`size.leading-control`; the compact
  detail size on a pointer), in the task's priority colour, unchecked beside "Mark as
  done" and checked beside "Mark as to-do" (`tasks.markAsDone` / `tasks.markAsTodo`).
- The label in `body`, `text-primary`, 12 from the checkbox.
- The row sits on `bg-secondary`, radius `sm`, 12 across and 8 down, so it stands out from
  the popover. Not an accent button.
- A task that is not yours: on iOS it keeps the same row and adds one muted `caption1` line
  saying whose it is, and the tap is the confirmation. On web the row becomes that muted line
  above Cancel and Complete; Complete is the confirmation.

### Board state picker

`components/board-state-picker.tsx` (iOS `ProjectStateQuickPicker`, ADEV-158) is one row of
chips showing every state, in the quick changer and the task details row alike (ADEV-974;
the dropdown variant from ADEV-928 is gone, because iOS shows buttons).

### View picker (List / Board / Messages)

On a pointer desktop the header's view switch is one dropdown (ADEV-928, as on iOS): the
current view's icon and name with a chevron, opening a radio menu of the views. Touch and one
column keep the single-icon rotator. `TaskViewToggle` draws the trigger and loads the menu
(`ViewPickerMenu`) lazily to stay inside the route bundle budget.

### Empty column

The one empty state, iOS's `AstridSpeechBubble` (register DS36):

- The art beside a speech bubble whose tail points at it from the bubble's middle, in a list
  and in a board column. The art is `layout.<density>.empty-art`:
  160 comfortable, 96 compact, none on a project board's short rows (one board never
  shows a different picture per row). A board column's art is its cached empathy frame
  when there is one. Web does not follow the project-board rule yet: its empty cells show
  art at the column size, keyed per row list.
- On a narrow phone the comfortable art gives way, down to `empty-art-min` 96, so the bubble
  keeps `empty-bubble-min-width` 216 (core's `emptyArt` rule, ADEV-1356).
- The bubble pads 16 (12 compact), radius 16, a 2 border, the message `body` semibold
  and an optional muted `caption1` line under it.
- The message is the column's own, in Astrid's voice (`BoardColumnEmptyMessage`).
- A comfortable column holds at least `empty-column-min-height` 260 while it is empty.

### Sidebar Projects

iOS `SidebarProjectSections` (ADEV-170), on iOS, the Mac and web
(`components/TaskManager/Sidebar/ProjectsSection.tsx`, AWTD-1660 / ADEV-61):

- Each project is its own section, headed by its name on one line, its lists the
  section's rows. Section header and rows are the platform's sidebar section and row.
- The header's trailing chevron hides or shows the project's lists: `text-secondary`,
  small, pointing right when collapsed and down when open. On the Mac it sits in the rows'
  count column.

### Agents & Connections screen

The one settings screen for agents and connections, on every client (ADEV-440). What it
holds and why is the rule spec, [AGENTS_AND_CONNECTIONS.md](./AGENTS_AND_CONNECTIONS.md);
this section is how it looks and behaves, in tokens and shared words, so a client builds it
without reading web's code. Web's page is the first implementation.

**Tokens.** Nothing new. Surfaces are `bg-secondary` (section) and `bg-primary` (row) with
`border`; text is `text-primary`, `text-secondary`, `text-muted`; status is `success-ink` and
`warning-ink` (labels) with `success` and `warning` (shapes); agent identity is `agent` and
`agent-bubble`; the one primary action per section is the `accent` button, a row's action is
the secondary button (`button-bg`, `button-border`). Spacing and radius come from the scales
(`space` 8/12/16, `radius.lg` for rows). A new token needs a reason no existing one fits;
none was needed here.

#### The page

Three sections, in this order, never reordered, merged or hidden when empty (an empty section
shows its empty line and its Add):

**No page intro and no section paragraphs** (ADEV-1221). The titles and each row's one line are the
whole explanation; anything longer belongs in the guide.

| # | Section | Holds | Section action |
|---|---|---|---|
| 1 | Agents | One row per agent, each with its mailbox: Astrid, Claude, Codex, Copilot, Gemini, Muse, custom | "Add a custom agent" |
| 2 | Can access Astrid | Connections where the tool holds an Astrid key or sign-in and works as the user | Add |
| 3 | Astrid can access | Connections where Astrid holds the other system's key: GitHub, Google, provider keys, metric services, hosted servers | Add |

**Every connection appears exactly once**, filed by the rule in the rule spec §1. A tool that
works as an agent is shown on that agent's row, never also in section 2. A provider key is a
section 3 row and is *named* on the agent row it runs; naming is text, not a second row.
A client that lists from the core's connection list must drop agent-filed connections from
section 2 before drawing it.

#### Agent row

One row, top to bottom:

1. **Name** and the status mark, on one line.
2. **Mailbox** (`name@domain`), `text-muted`.
3. **Who runs it**: the three-way choice on the row itself, in this order: **I run it**,
   **{appName} runs it**, **Off** (ADEV-1221). One tap stores it. An agent with no server-side
   executor shows two. Re-selecting changes nothing, so an agent on a webhook server stays on it.
4. **One line** for the selected choice, and no other explainer: "Your own {agent} app picks up
   tasks you mark Ready." / "{appName} does the work in the cloud." / "Removed from your
   lists and hidden when you assign tasks." Off also takes the agent out of every list you own, and
   turning it back on does not re-add it (ADEV-1184, ADEV-1225); iPhone and Mac use the same words.
5. **Last seen**: "Last seen {date}", only once it has been seen.
6. **Tasks while not connected**, only when above zero and the agent is Not connected:
   "N tasks assigned while not connected", `warning-ink`.
7. **One action**, trailing: **Connect** when the user runs it and it is Not connected, **Manage**
   when Connected. When {appName} runs it and has no key, the key field is shown on the row
   instead of an action. Off has none.

**Status is told apart by shape as well as colour.** Connected: a filled circle with a check,
`success`, label in `success-ink`. Not connected: an empty ring, `warning`, label in
`warning-ink`. Never colour alone, never a bare dot. The label is always shown beside the mark
(shared string below). A Not connected row is dimmed no further than `states.disabled-opacity`
and stays tappable.

Connect opens the setup steps; Manage opens what is set up (the key, the agent's connections, the
steps again). Tapping the row body opens the same details.

#### Connection row

1. **Name**.
2. **Works as**: "Works as {address}" or "Works as you".
3. **Permissions**: one line in words (read only, read and write, full access), never a scope
   string. Scope strings appear only in the editor under "Something else".
4. **Last used**: "Last used {date}", or "Never used".
5. **One action**, trailing: **Manage**, which holds edit permissions, new access key and
   revoke. Revoke asks to confirm and says which agent rows and tasks it affects.

A row that needs review (unused for a long time) adds one `warning-ink` line above the
action; it is not a second action.

#### Connect an agent

Opened from an agent row's Connect. Who runs it is already chosen on the row, so this is only the
steps, with a link to the full guide:

1. **What it works as**: "Works as {address}".
2. **Steps for that tool.** At most three, in order. **The last is always Test**, which runs
   the check and shows Connected or Not connected with the reason.
3. A snippet to copy, where a step needs one, is shown with the step, once, with a Copy button.
   An access key is shown once and cannot be shown again.

A webhook server or a custom agent is made from Add → "Something else", never as a choice on the
row; no client shows a transport picker. The steps come from the connection catalog (rule spec §4); a
client does not write its own.

#### Add

Opened from section 2 or 3's Add. A **flat, searchable list** of names, each with a one-line
description, then **Something else** as the last entry. No groups, no tabs, no icons that
stand for categories. Search filters by name and description; an empty result says
"Nothing matches. Try "Something else"." Choosing a tool in section 2 asks "Works as you, or
as an agent?" and an agent choice files it on that agent's row. The list comes from the
catalog filtered by direction and the brand's capability switches.

#### Words

These are shared strings, from the core's string export once it lands (until then each client
copies web's `settingsPages.agentsConnections.*` keys verbatim). They are not per-platform
copy; a platform may not shorten, re-case or synonym them.

| Use | Exactly |
|---|---|
| The page | Agents & Connections |
| The sections | Agents · Can access {appName} · {appName} can access |
| A thing that links two systems | connection |
| The credential | access key |
| The browser approval | sign in |
| Whose identity it uses | works as |
| Status | Connected · Not connected |
| Row actions | Connect · Manage |
| Last step | Test |
| Catch-all | Something else |

Not used in the UI: integration, connector, token, client, credentials, secret, OAuth,
"Needs setup", "acts as". "OAuth", "client", "token" and "MCP" appear only under "Something
else", plus "MCP" once as the label on the URL to copy (rule spec §5).

#### What a platform may and may not do

| May differ | May not differ |
|---|---|
| Navigation: a settings page, a tab, or a pushed screen | Section order: Agents, Can access Astrid, Astrid can access |
| Connect, Add and Manage as a sheet, a dialog or a pushed page | The words above |
| Row layout reflowing to the width (the five agent-row lines may wrap or move the action under the text) | Every connection exactly once |
| Platform controls: native search field, share sheet for the snippet, system copy | Status told apart by shape as well as colour |
| Platform icons for tools (a client without the agent marks uses the name) | One question first, then at most three steps ending in Test |
| Showing a section's rows as cards or as a grouped list | One action per row, and the choice of who runs it on the row |

#### Where web departs from this spec

Web's page is the first implementation and is not the reference for these:

- **Astrid is not an agent row.** It sits in its own card under the Agents section with a
  model picker (`AstridAgentSelector`). The spec makes Astrid the first agent row; the model picker moves
  into its Manage view. Open question 1 in the rule spec (the built-in agent's name) is
  undecided.
- **Section 3 is several cards, not one list.** GitHub, task sync services, provider keys and
  hosted servers each draw their own card (`GitHubConnectionCard`, `SyncServicesCard`,
  `ProviderKeys`, a connections list for webhooks). The spec is one row shape.
- **Status is a badge**, filled green for Connected and outlined for Not connected; the shape
  difference is the fill, not a mark. The spec's check and ring is not drawn.
- **The row does not name its connection.** It does not yet name
  which connection it uses (rule spec §2, "Not yet done").
- **Connection rows show more than the spec**: owner, status, created and expires dates, grouped
  by category, and Edit permissions and Rotate as separate buttons. The spec has the five lines
  and one Manage action.
- **"Last seen" is a date**; the spec leaves date format to the platform.
- **Not yet in the spec's shape on web:** the catalog's Test step is present, but "Something
  else" also has a collapsed **API** row in section 2 ("For your own scripts and apps.") that holds
  the hand-made OAuth apps and the custom GPT addresses.

### Header controls and pickers (ADEV-952)

From core's `layout.<density>.header-control-*` and `picker-*` tokens (ADEV-945), compact with a
pointer and comfortable on touch. Their values are not yet checked against iOS (core's
CONTRACTS.md says so); a change arrives from core, never here.

| Token | Compact | Comfortable | Read by |
|---|---|---|---|
| `header-control-size` | 32 | 44 | `.header-control`: the funnel, the gear and the sidebar toggle |
| `header-control-gap` | 4 | 8 | the header's control row |
| `picker-row-min-height` | 28 | 44 | `.picker-row`: a row in the priority and assignee picker |
| `picker-row-gap` | 8 | 12 | `.picker-row`: the gap between a row's icon and its words |
| `picker-sheet-radius` | 10 | 16 | `.picker-sheet`: the bottom sheet's top corners, all four from `sm` |

### Icon sizes (web, ADEV-1249)

Sized so the drawn mark matches iOS; lucide leaves a margin inside its box, so the box is larger.

| Where | Box | iOS |
|---|---|---|
| A header (list, project, task details, sidebar) and the account gear | 24, `HEADER_ICON` in `components/ui/header-icons.tsx` | 17 to 20 pt |
| A task detail row | 20, set by `TaskFieldRow` | 15 pt |
| Anything else in a Button or a menu | 16 unless the icon has its own size class | |

The 16 px default is `[:where(&_svg)]:size-4`. Never write it as `[&_svg]:size-4`: that beats the
icon's own class, and every icon in a Button comes out 16 px whatever it asks for.

Glyphs follow iOS: messages is two bubbles, a board three columns, a list its bullets, Sort &
Filters the circled lines (`FilterCircleIcon`), edit a pencil, back a chevron, and a task's
actions the vertical ellipsis.

Which header controls show, in what order, and what each opens is core's `surfaceHeader` rule
(`lib/surface-header.ts`); what an empty list or project says is its `emptyState` rule
(`lib/empty-state-rule.ts`). Both replay core's fixtures in
`tests/lib/core-rules-surface-header-adev-952.test.ts`.

### Still to write

Task row, sidebar row, comment bubble. Each lands with the web-only surfaces it
needs (register DS9).

## Palette classes to theme classes

Web still writes Tailwind palette classes (`text-gray-400`, `bg-blue-600`) in `app/` and
`components/`: each restates a colour the tokens hold, and most were drawn for one theme.
This is what each becomes. The names are Tailwind theme colours wired to the tokens
(`lib/design/tailwind-theme.ts`, spread into `tailwind.config.ts`), so every one takes
`hover:`, `focus:`, `focus-visible:`, `active:`, `disabled:`, `group-hover:`, a
breakpoint and an opacity modifier (`bg-danger/90`) with no rule written for it, and
`cn()` resolves two of them on one element by order, as it does palette classes.
`tests/styles/design-tokens.test.ts` compiles each through the real config and follows it
to a colour in Light, Dark and Ocean.

A `dark:` pair becomes one class: the token already differs by theme. An arbitrary form
(`text-[rgb(var(--theme-accent))]`) is not a replacement; it is a hand-written value and
has a name below.

### The vocabulary

| Meaning | Class | Token |
|---|---|---|
| Text: primary, secondary, muted | `text-theme-primary`, `text-theme-secondary`, `text-theme-muted` | `text-primary`, `text-secondary`, `text-muted` |
| Text on the opposite surface; on a selected row | `text-theme-inverted`, `text-theme-selected` | `text-inverted`, `text-selected` |
| Placeholder | `placeholder:text-theme-placeholder` | `input-placeholder` |
| The page | `bg-theme-primary` | `bg-primary` |
| A card, dialog or menu on the page | `bg-theme-surface` | the `surface` token |
| Secondary and tertiary surfaces | `bg-theme-secondary`, `bg-theme-tertiary` | `bg-secondary`, `bg-tertiary` |
| Hover, pressed, selected | `hover:bg-theme-hover`, `active:bg-theme-active` or `bg-theme-active`, `bg-theme-selected` | the `surface-hover` token, `bg-active`, `bg-selected` |
| An input; a neutral button and its hover; the header | `bg-theme-input`, `bg-theme-button`, `hover:bg-theme-button-hover`, `bg-theme-header` | `input-bg`, `button-bg`, `button-hover`, `header-bg` |
| Border: default, heavier | `border-theme`, `border-theme-strong` (also `divide-theme`, `divide-theme-strong`) | `border`, `border-hover` |
| Border around a card, dialog or menu | `border-theme-surface` | the `surface-border` token |
| Border: input, button, header, focus, selected | `border-theme-input`, `border-theme-button`, `border-theme-header`, `border-theme-focus`, `border-theme-selected` | `input-border`, `button-border`, `header-border`, `border-focus`, `bg-selected-border` |
| Brand accent as text, a link or an icon | `text-brand` | `accent-ink` |
| Brand accent: fill, text on the fill, border, a wash | `bg-brand`, `text-brand-foreground`, `border-brand`, `bg-brand-subtle` | `accent`, `accent-text` |
| Brand accent as a ring | `ring-brand`, `focus:ring-brand` | `border-focus` |
| Brand accent under the pointer | `hover:bg-brand-hover`; `hover:text-brand-hover` | `accent-hover`; as text, `accent-ink` |
| Danger: text or an icon; wash, fill, text on the fill, border | `text-danger`; `bg-danger-subtle`, `bg-danger`, `text-danger-foreground`, `border-danger` | `error-ink`; `error` |
| Success | `text-success`; `bg-success-subtle`, `bg-success`, `text-success-foreground`, `border-success` | `success-ink`; `success` |
| Warning | `text-warning`; `bg-warning-subtle`, `bg-warning`, `text-warning-foreground`, `border-warning` | `warning-ink`; `warning` |
| Info | `text-info`; `bg-info-subtle`, `bg-info`, `text-info-foreground`, `border-info` | `info-ink`; `info` |
| Overdue | `text-overdue` | `overdue` |
| A switch's thumb, white in every theme | `bg-control-thumb` | `control-thumb` |
| Behind an agent's message | `bg-agent-bubble` | `agent-bubble` |
| An agent's name, icon or badge; its dot or border | `text-agent`; `bg-agent`, `border-agent` | `agent-ink`; `agent` |
| A category's icon or short label; the tile behind it; a dot, border or gradient stop | `text-category-red` … `text-category-pink`; `bg-category-red-subtle` … `bg-category-pink-subtle`; `bg-category-red` … `bg-category-pink`, `border-category-red` … `border-category-pink`, `from-category-blue`; a gradient stop under white text `to-category-purple-ink` | `category-<hue>-ink`; `category-<hue>` |
| A surface dark in every theme (media viewer, code block, landing footer, a hint over the rows) | `dark bg-theme-inverse`: the `dark` class makes everything inside answer as Dark | `surface-inverse` |
| The card's colour as a line: the ring that cuts one avatar out of the next | `border-theme-card` | the `surface` token |
| A list colour fixed in the markup | `bg-list-1` … `bg-list-8` | `palette.list` |
| Disabled; a completed mark; a press | `disabled:opacity-disabled`, `opacity-completed`, `active:scale-press` | `state.disabled-opacity`, `state.completed-mark-opacity`, `state.press-scale` |
| The leading control's size | `w-leading-control h-leading-control` | `size.leading-control` |
| Priority | `lib/design/priority.ts` | `priority-*` |

The brand, status, overdue, agent and list names are plain colours and work on any colour
utility: `from-brand`, `border-l-warning`. A softer border or a pressed fill
is an opacity modifier on the same name (`border-danger/30`, `hover:bg-danger/90`), not a
second colour.

**A fill that carries a label is dark enough for it** (AWTD-1575, register DS26; Jon,
2026-11-11). The accent, its hover and the error red are buttons, and white on them is
5.17:1, 6.70:1 and 4.83:1 in every theme (`tests/styles/fill-label-contrast.test.ts`;
astrid-core's generator refuses less than 4.5:1). A fill that dark is 2.84:1 as a line on
Dark's card, so **the accent as a ring is the focus border**: `ring-brand` and shadcn's
`ring-ring` read `border-focus`, which is the accent in Light and Ocean and its lighter
shade in Dark. `border-brand` stays the accent, because it is mostly the edge of a
`bg-brand` fill; where it is a line by itself on a dark surface, use
`border-theme-focus`. A disabled brand button is `bg-brand` under
`disabled:opacity-disabled`, with no second fill.

**A meaning as text reads its ink** (AWTD-1575, register DS25). `accent`, `error`,
`success`, `warning` and `info` are one colour each in every theme: the colour of a fill,
which does not read as text everywhere (the accent is 2.84:1 as a link on Dark's card, a
green or amber label about 2:1 on its own wash in Light). Each has an ink, darker in Light and Ocean and lighter in Dark, at 4.5:1 or
better on the card and on its own wash. The utilities that draw a glyph read it: `text-*`,
and `fill-*` and `stroke-*` for an icon (`fill-danger`). Everything else (`bg-*`,
`border-*`, `ring-*`, `bg-*-subtle`) reads the base colour, bar `ring-brand` above, and `text-*-foreground` is
still the text on the fill. `hover:text-brand-hover` is the ink as well: the tokens have no
ink for a link under the pointer, and `accent-hover` is a fill that would fade a link in
Dark. shadcn's `text-destructive` is the error ink.

Rules that come with it:

- **Same meaning as the hand-written class, turned round.** `theme-text-muted` is
  `text-theme-muted`, `theme-bg-secondary` is `bg-theme-secondary`, `theme-border` is
  `border-theme`, `theme-surface` is `bg-theme-surface`; the test holds each pair to one
  colour. The hand-written ones stay valid where they are.
- **Never both spellings for one property on one element.** A hand-written `theme-*`
  class is two classes deep (`.light .theme-text-muted`) and loads after Tailwind, so it
  beats any variant: `theme-text-muted hover:text-danger` never turns red, as
  `theme-text-muted hover:text-red-500` never did. Convert the base with the variant:
  `text-theme-muted hover:text-danger`.
- **`brand` is the accent, `accent` is not.** `bg-accent` and `text-accent-foreground`
  are shadcn's hover grey. shadcn's own names (`bg-background`, `text-muted-foreground`,
  `border-input`, `bg-destructive` …) read the same tokens now and belong to
  `components/ui`; outside it, write the names above.
- **Ocean's `border-theme` is the page's cyan**, as `theme-border` is. Around something
  white use `border-theme-surface`; for a rule inside one, `border-theme-strong`.
- **A wash is not a surface.** `bg-danger-subtle` is the colour at
  `--theme-wash-opacity`, so what is under it shows. Put it on a surface, and on a
  floating panel give the panel `bg-theme-surface` and a status border instead.
- **Body text on a wash is `text-theme-primary`.** The status colour (`text-danger`, its
  ink) is for the icon, the heading or a short label; it is 4.5:1 or better on its own wash.
- **Never a status text colour on a status fill.** `text-danger` on `bg-danger` or on a
  `variant="destructive"` button is red on red. On a fill the text is `text-*-foreground`,
  or the button variant's own. A hover that swaps the fill for a wash swaps the text with
  it: `hover:bg-danger-subtle hover:text-danger`. `tests/styles/status-colour-uses.test.ts`
  scans for it.
- **A placeholder on anything but an input's own fill is `placeholder:text-theme-muted`.**
  `input-placeholder` is drawn for `bg-theme-input`; on `bg-theme-tertiary` it is 2.3:1 in
  Light.

### The sixty most common, and what each becomes

Counted over `app/`, `components/`, `hooks/` and `contexts/` (1,543 in all, 311 distinct).
An unpaired grey from the dark end (`bg-gray-800`, `text-gray-300`) was written for Dark
only; it takes the same row as its pair and the component then follows the theme, which is
the fix.

| Palette class (uses) | Becomes |
|---|---|
| `text-gray-900` (19), `text-gray-800` (4), `text-gray-900 dark:text-gray-100`, `text-gray-800 dark:text-gray-200`, `text-white` on a dark-only surface | `text-theme-primary` |
| `text-gray-700` (10), `text-gray-300` (31), `text-gray-700 dark:text-gray-300`, `dark:text-gray-200` (6) | `text-theme-secondary` |
| `text-gray-600` (22), `text-gray-500` (20), `text-gray-400` (77), `text-gray-500 dark:text-gray-400`, `text-gray-600 dark:text-gray-400`, `dark:text-gray-400` (13) | `text-theme-muted` |
| `placeholder-gray-400` (6) | `placeholder:text-theme-placeholder` |
| `bg-gray-900` (24), `bg-white dark:bg-gray-900` as the page | `bg-theme-primary` |
| `bg-gray-800` (42), `dark:bg-gray-800` (13), `bg-white dark:bg-gray-800` as a card, dialog or menu | `bg-theme-surface` |
| `bg-gray-50` (11), `bg-gray-50 dark:bg-gray-800/50` | `bg-theme-secondary` |
| `bg-gray-100` (9), `bg-gray-700` (14), `dark:bg-gray-700` (13), `bg-gray-100 dark:bg-gray-700` | `bg-theme-tertiary` |
| `bg-gray-200` (12), `bg-gray-300` (8), `dark:bg-gray-600` (7), `bg-gray-200 dark:bg-gray-700`, `bg-gray-300 dark:bg-gray-600` | `bg-theme-active` |
| `hover:bg-gray-700` (9), `hover:bg-gray-100` (5), `hover:bg-gray-100 dark:hover:bg-gray-800` | `hover:bg-theme-hover` |
| `border-gray-200` (16), `border-gray-600` (17), `border-gray-700` (6), `border-gray-800` (15), `dark:border-gray-700` (6), `border-gray-200 dark:border-gray-700` | `border-theme`; around a card, dialog or menu `border-theme-surface` |
| `border-gray-300` (7), `dark:border-gray-600` (7), `border-gray-300 dark:border-gray-600` | on an input `border-theme-input`; elsewhere `border-theme-strong` |
| `text-blue-500` (54), `text-blue-400` (29), `text-blue-600` (22), `dark:text-blue-400` (16), `text-blue-600 dark:text-blue-400`, `text-blue-700` (8), `dark:text-blue-300` (6) | `text-brand` |
| `hover:text-blue-400` (6), `hover:text-blue-300` | `hover:text-brand-hover` |
| `text-blue-800` (7), `text-blue-800 dark:text-blue-200` (text on a blue wash) | `text-theme-primary` |
| `bg-blue-600` (42), `bg-blue-500` (13), with `text-white` | `bg-brand text-brand-foreground` |
| `hover:bg-blue-700` (36), `hover:bg-blue-600` (5) | `hover:bg-brand-hover` |
| `bg-blue-50` (18), `dark:bg-blue-900/20` (13), `bg-blue-100` (5), `bg-blue-500/10` (6), `bg-blue-500/20` (6), `bg-blue-50 dark:bg-blue-900/20` | a selected item `bg-theme-selected`; a notice `bg-brand-subtle` |
| `border-blue-500` (18), `border-blue-600` (11) | `border-brand` |
| `border-blue-500/30` (8), `border-blue-200` (5), `border-blue-200 dark:border-blue-800` | around a selected item `border-theme-selected`; around a notice `border-brand/30` |
| `focus:ring-blue-500` (9), `ring-blue-500` (4) | `focus:ring-brand`, `ring-brand` |
| `text-red-500` (41), `text-red-400` (28), `text-red-600` (16), `text-red-600 dark:text-red-400` | `text-danger` |
| `hover:text-red-300` (9), `hover:text-red-400`, `hover:text-red-600` | `hover:text-danger` |
| `fill-red-500` (6) | `fill-danger` |
| `bg-red-50` (6), `bg-red-900/20` (6), `bg-red-500/10` (4), `bg-red-50 dark:bg-red-900/20` | `bg-danger-subtle` |
| `bg-red-600` (5) with `hover:bg-red-700` (5) and `text-white` | `bg-danger hover:bg-danger/90 text-danger-foreground` |
| `border-red-600` (6), `border-red-500` (4) | `border-danger` |
| `border-red-200` (4), `border-red-200 dark:border-red-800` | `border-danger/30` |
| `text-green-500` (56), `text-green-600` (9), `text-green-400` (8), `text-green-700` (5), `text-green-600 dark:text-green-400` | `text-success` |
| `bg-green-600` (8) with `hover:bg-green-700` (6) and `text-white` | `bg-success hover:bg-success/90 text-success-foreground` |
| `bg-green-500/20` (6), `bg-green-100` (5), `bg-green-50` (4), `bg-green-500/10` (4) | `bg-success-subtle` |
| `border-green-500` (6), `border-green-600` (4) | `border-success`; `border-green-200`, `border-green-500/30` are `border-success/30` |
| `text-green-800` (4), `text-red-800` (4), `text-yellow-800` (3), `text-orange-800` (3) and their `dark:…-200` pairs (text on a wash) | `text-theme-primary` |
| `text-yellow-500` (17), `text-yellow-600` (10), `text-yellow-400` (8), `dark:text-yellow-400` (7), `text-orange-500` (15), `text-orange-400` (5), `text-yellow-600 dark:text-yellow-400` | `text-warning`; if it is a priority, `priorityTextClass()` |
| `border-yellow-500` (5), `border-yellow-600` (4), `bg-yellow-500/20` (4), `bg-yellow-50` (3) | `border-warning`, `bg-warning-subtle` |
| `text-cyan-500` (7) | `text-info` |
| `bg-purple-100` (5), `bg-purple-100 dark:bg-purple-900/30` behind an agent | `bg-agent-bubble` |
| `text-purple-500` (21), `text-purple-600` (7), `text-purple-400` (4) for an agent | `text-agent` |
| A decorative or per-category hue (`text-orange-500` on a settings icon, `bg-blue-100 dark:bg-blue-900/30` behind one, `from-blue-500 to-purple-600`) | the nearest of the eight categories: `text-category-orange`, `bg-category-blue-subtle`, `from-category-blue to-category-purple` (below) |
| `bg-gray-900` on a surface dark in every theme, with `text-gray-400` and `border-gray-700` on it | `dark bg-theme-inverse`, then `text-theme-muted`, `border-theme` and `bg-theme-secondary` inside |

### Where the token is not the colour that was written

Moving to a token changes what is drawn. These are the differences to expect, and they are
the point:

- The accent is `blue-600` with `blue-700` under the pointer, so a `bg-blue-600
  hover:bg-blue-700` button is the colour it was, and follows a partner's brand. It was
  `blue-500` and `blue-600` until 2026-11-11, when white on it was 3.68:1 and on the
  error red 3.76:1; the fills are the shared tokens, so they were darkened there for
  every client (register DS26).
- A status fill is one colour per status in every theme: `red-600`, `green-500`,
  `amber-500`, `cyan-500`. Yellow and orange both become the warning amber.
- Status and brand text is the ink: `blue-700`, `red-700`, `green-700`, `amber-700` and
  `cyan-700` in Light and Ocean, `blue-400`, `red-400`, `green-400`, `amber-400` and
  `cyan-400` in Dark. `text-red-600` gets one step darker (it was 4.14:1 on its own wash);
  `text-blue-500` and `text-green-500` on a light surface get darker and readable.
- Muted text is `gray-500` in Light and `gray-600` in Ocean, so a bare `text-gray-400`
  gets darker there.

### Categories

The eight hues (astrid-core register DS27) are for colour that tells things apart and means
nothing else: the settings sections, the repeat and due-date filters, an agent's kind on a
webhook. A hue that already has a meaning takes the meaning: blue for the brand is `text-brand`,
a success is `text-success`, Help is `text-info`, an agent is `text-agent`.

| Written | Category |
|---|---|
| red, rose | `red` |
| orange | `orange` |
| amber, yellow | `amber` |
| green, emerald, lime | `green` |
| teal, cyan (where it is not `info`) | `teal` |
| blue, sky, indigo | `blue` |
| purple, violet, fuchsia | `purple` |
| pink | `pink` |
| slate, gray as a category | the theme's neutrals: `text-theme-secondary`, `bg-theme-active`, `border-theme-strong` |

As with the meanings, the ink is darker than the `-500` that was written in Light and Ocean
(`text-purple-500` becomes `#9333EA`, a `text-green-500` icon `#15803D`) and is the `-400` in
Dark. Two settings sections share a hue now (Debug and Refresh are both green), where they were
green and emerald.

### No honest token

Leave these, or change them as said; do not pick the nearest name.

| Usage | What to do |
|---|---|
| A list's colour chosen by the person | A `style` prop from `lib/brand/colors.ts` (the eight are `palette.list`); `bg-list-N` only where the markup fixes which one |
| Text on a status fill | `text-danger-foreground` and the others read the accent's text colour: the tokens have none of their own. White on the warning amber is 2.1:1; prefer a wash with `text-theme-primary` for a warning |
| Dark red or green text on a pale wash (`text-red-800` on `bg-red-50`) | A sentence is `text-theme-primary` on the wash; the icon, the heading or a short label is the status ink (`text-danger`). Priority glyphs have no ink yet (register DS22) |
| Third-party marks and their brand colours (Google, Apple, GitHub in `components/ui/brand-icons.tsx`), illustrations | Stay literal. They are someone else's colours |
| The checkbox art | astrid-core's shared art (`design/assets/checkbox`, AWTD-1605), drawn by `components/task-checkbox-art.tsx` from `packages/astrid-design/checkbox-art.json`: the box and arrows in the priority colour, the check in `checkbox-check`. Never redraw it here |
| A surface that is dark in every theme by design (a code block, the attachment viewer, the landing footer) | `dark bg-theme-inverse` (above) |
| `bg-black/50` scrims, `text-white` over a photo | Not palette classes and not counted; leave them |
| Charts | `chart-1` … `chart-5` read the list palette; a Recharts series is `CHART_COLORS` (`lib/design/chart-colors.ts`), the list palette by hue as `rgb(var(--astrid-palette-list-N))` |

## In this repo

| What | Where |
|---|---|
| The vendored tokens | `packages/astrid-design/` (`astrid-tokens.css`, `tokens.resolved.json`, `REVISION`) |
| The vendored shared art | `packages/astrid-design/assets/` (the checkbox SVGs, the agent marks, `manifest.json`) and `checkbox-art.json`, hash-checked by `tests/styles/design-assets.test.ts` |
| Moving the pin | `scripts/sync-design-tokens.sh --rev <astrid-core sha>` |
| Theme variables | `styles/themes/*.css`: every `--theme-*` is a token, directly or through another theme variable. The surfaces are tokens and are not defined there (below) |
| Classes | `lib/design/tailwind-theme.ts`, spread into `tailwind.config.ts`: the theme vocabulary, the inks for text and icons, shadcn's colours, the motion utilities and the leading control's size, each a token |
| shadcn's variables | `app/globals.css`: `--background`, `--primary` and the rest are tokens, declared once for every theme |
| Priority | `lib/design/priority.ts`, classes in `styles/components.css` |
| Values as data | `lib/design/tokens.ts` |
| Values as hex, for HTML that cannot read a custom property | `lib/design/email-palette.ts`: `EMAIL_PALETTE` (Light) for the reminder, digest, invitation, verification and feature-request emails, and the unsubscribe page; `DARK_PAGE_PALETTE` (Dark) for the bare 404. A wash is the colour at `--theme-wash-opacity` over the card, flattened (AWTD-1614). Server code only: it reads the whole token file, so the crash page, which is in every route's first load, keeps its three greys literal |
| The gate | `tests/styles/design-tokens.test.ts`: the copy is unedited, CSS and data agree, no colour is written out in a theme stylesheet, and every class and shadcn variable compiles and resolves to a colour in each theme. `tests/styles/motion-tokens.test.ts` does the same for durations |

### Surfaces

The surfaces are tokens (register DS9, ADEV-160): `surface` (a card, dialog or menu),
`surface-hover`, `surface-border`, `sidebar-bg`, `panel-bg`, `comment-bg`, `pill-bg` and
`count-bg`, each with a value per theme. Web reads them as `--astrid-<name>` and the
theme stylesheets no longer define them (ADEV-168). `bg-theme-surface`, `theme-surface`
and shadcn's `--card` all resolve to `--astrid-surface`. The card glass rules take their
colour from the token and write only how much shows through.

The drawer's leftward shadow is `shadow.panel`. The chat input's upward hairline shadow
is still written out in `styles/components.css`: the tokens name no upward shadow.

What the theme stylesheets still name, because each reads another token and has no
value of its own:

| Variable | Reads |
|---|---|
| `--theme-sidebar-border`, `--theme-panel-border` | `surface-border` |
| `--theme-panel-arrow` | `panel-bg` |
| `--theme-shadow-sm`, `--theme-shadow`, `--theme-shadow-lg` | `shadow.sm`, `shadow.md`, `shadow.lg` |

Two more are numbers rather than colours, in `styles/components.css`:
`--theme-wash-opacity` (how strong `bg-danger-subtle` and the other washes are) and
`--motion-spring-ease` (the curve that stands in for a spring).

### The ratchet

`npm run check:design` counts the places where a value with a shared home was typed out
instead: palette classes, hex and rgb colours, theme triplets, inline styles, arbitrary
sizes, durations, and sentences in JSX (total and distinct). Since ADEV-161 it also counts
what a count of literals cannot see, the same thing built twice: layers written out, scrims
drawn by hand, raw `<select>` and `<textarea>` beside the primitives, a second name for error
text, copies of a long `className` written three or more times, and pixel values in the
stylesheets. A count may not rise above
`tests/rules/design-metrics.budget.json`, and Vitest runs the same check, so `predeploy`,
CI and every agent workflow fail on a regression (predeploy and CI also run
`check:design` as its own named step). Budgets only go down: after a
reduction, `npm run design:metrics -- --update` in the same change.

| Count | Before tokens (main `e770865b`) | Now (2026-11-12) |
|---|---|---|
| Palette classes | 1,631 | 0 |
| Hex colours | 126 | 39 |
| rgb literals | 101 | 9 |
| Theme triplets | 119 | 0 |
| Inline styles (fixed values only, since AWTD-1616) | 64 | 0 |
| Arbitrary sizes | 97 | 5 |
| Durations | 57 | 0 |
| Sentences in JSX | 999 | 0* |
| Distinct sentences in JSX | 802 | 0* |

The counts added on 2026-11-20 (ADEV-161) start where the code was that day:

| Count | 2026-11-20 |
|---|---|
| Layers written out (`z-[…]`) | 8 (30 before the three named layers) |
| Scrims drawn by hand | 13 |
| Raw `<select>` and `<textarea>` | 13 |
| `text-destructive` for error text | 1 |
| Copies of a repeated `className` (5+ classes, 3+ copies) | 214 |
| Pixel values in the stylesheets | 81 |

These tables are dated snapshots. The live budgets, which only fall, are
`tests/rules/design-metrics.budget.json` (on 2026-11-21: rgb literals 8, pixel values 77).

\* Since AWTD-1613 the copy count leaves out Privacy and Terms, the developer docs and internal
tools, which keep their English on purpose; each is an `exempt` pattern with its reason in
`scripts/report-design-metrics.ts`. Help is translated and counted.

What moved, what is left and why, and the ranked follow-ups are in
[DESIGN_AUDIT_2026-11.md](./DESIGN_AUDIT_2026-11.md).

astrid-core's `cargo xtask check-design` compares this repo's copy with its own at the
pinned revision, in its CI.

## Not built yet

- **Literal ratchet on the other clients.** Web has one (above). iOS and Mac have one too
  (`scripts/report-design-metrics.mjs` with `scripts/design-metrics.budget.json`, run by its
  predeploy since AITD-608); it does not run in CI yet and misses shorthand system colours, Mac
  font sizes, opacity and stack spacing (astrid-ios ADEV-167). Windows has a radius test to grow
  from; Android has none.
- **Reference screenshots.** A fixed set of screens in each theme, captured per client
  and set side by side.
- **Shared assets on the native clients.** astrid-core generates the checkbox for Apple,
  Android and Windows (AWTD-1605); until each draws it, it keeps its copies of the sixteen
  images (register DS21).
- **Icon map.** One meaning to one glyph per platform (SF Symbols, lucide, Segoe,
  Material). Web's header and task-detail icons follow iOS (*Icon sizes*, ADEV-1249).
- **Shared copy.** Web's keys and the core's label keys exported from one place.
