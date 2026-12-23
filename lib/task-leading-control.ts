/**
 * The leading control on a task — the thing at the start of the row you can
 * tap to complete it.
 *
 * It answers ONE question, "whose task is this?", and that question has THREE
 * answers, not two (task 2bb1b196, companion to iOS/Mac 42013da7):
 *
 *   assigned to someone else  ->  their photo, in a priority-coloured square
 *   assigned to you           ->  the completion checkbox
 *   assigned to nobody        ->  "U", in a priority-coloured square
 *
 * Unassigned used to be folded in with "mine", so a task nobody owns looked
 * exactly like a task you own — two different states rendering identically.
 *
 * iOS keeps this in one pure `TaskLeadingControl.kind(assigneeId:currentUserId:)`
 * so the row, the detail and quick add cannot disagree about the same task.
 * This is the web mirror. Decide here, render in
 * `components/task-leading-control.tsx`, never per component.
 *
 * The MARK changes between the three. Tapping your own checkbox completes the
 * task.
 *
 * THERE IS NO PROJECT LAYOUT ON WEB ANY MORE (ADEV-56). Task ffa5bbb5 added a
 * "project" display mode in which your own task wore your photo and every tap
 * opened the options popover; Jon removed it once board items opened in a
 * popout. The stored `taskDisplayMode` survives for the native clients, but
 * nothing here reads it.
 *
 * A BOARD'S TASK CHANGES THE ACTION (task 036ef139): tapping it opens the
 * options sheet — the board's states are otherwise unreachable from the row.
 * ADEV-457 then changed the MARK there too: your own OPEN task on a board card
 * is your photo, not the checkbox (completed stays checked). See `leadingControlOpensOptions`
 * below for why the two are decided separately.
 *
 * SOMEONE ELSE'S TASK CHANGES THE ACTION EVERYWHERE (AWTD-877, with iOS
 * AITD-375). Jon, for both platforms: "When not yours, always confirm before
 * completing. On web and iOS it should give the popover to show assignment,
 * complete, priority and status options just like in project mode." So the
 * tap opens the sheet on every surface, and completing from that sheet asks
 * first. The mark is untouched: it was already their photo. ADEV-56 widened
 * the confirmation to any task that is not yours — unassigned included — see
 * `completionNeedsConfirmation`.
 *
 * A TAP COMPLETES ONLY WHAT IS DRAWN AS A CHECKBOX (AWTD-919, with iOS
 * AITD-382). The three rules above are all about WHERE you are and WHOSE the
 * task is, and between them they never asked about the mark on screen — so an
 * unassigned task on a plain list row completed on a tap while displaying "U".
 * That glyph exists BECAUSE a task nobody owns was being depicted exactly like
 * a task you own; completing on a tap is what a checkbox means, and it is not
 * what "U" means. The mark is now the first thing the action asks about.
 *
 * The three ownership states therefore agree at last: nobody's, an agent's and
 * another person's task all open the sheet on a row. The first two had only
 * ever agreed by accident — an agent is an avatar with an id that is not
 * yours, so `isSomeoneElses` caught it, while unassigned fell through every
 * clause. iOS collapsed its `.listRow` and `.detail` cases into one for the
 * same reason: they had been disagreeing about the same task.
 */

import { priorityColor } from '@/lib/design/priority'

export type TaskLeadingControlKind = 'avatar' | 'checkbox' | 'unassigned'

/** Where the control is drawn. Only a board card draws your own open task as your photo (ADEV-457). */
export type TaskLeadingControlSurface = 'listRow' | 'boardCard'

export interface TaskLeadingControlInput {
  assigneeId?: string | null
  currentUserId?: string | null
  /** Completed tasks need a mark that can read as checked; "U" cannot. */
  completed?: boolean
  /** Absent means a list row, which is every caller that predates ADEV-457. */
  surface?: TaskLeadingControlSurface
}

/**
 * Is this task assigned to somebody who is not the person looking at it?
 *
 * The one question behind both of the rules below, so they cannot answer it
 * differently. iOS keeps the same predicate in `TaskLeadingControlKind`, and the
 * three traps it exists to avoid are all cases where a near-miss looks right:
 *
 *  1. "Is it an avatar" is NOT "is it theirs". iOS and Mac's project layout
 *     still puts your own photo on your own task (task ffa5bbb5), so keying
 *     anything off the MARK makes people confirm their own completions. This
 *     compares ids.
 *  2. Unassigned is nobody's, and `''` is how the API says unassigned — not
 *     just null. There is no one whose work you would be finishing.
 *  3. An unknown viewer counts as "not yours". If `currentUserId` is absent you
 *     cannot show the task is theirs, and the safe answer is the one that asks.
 */
export function isSomeoneElsesTask({
  assigneeId,
  currentUserId,
}: {
  assigneeId?: string | null
  currentUserId?: string | null
}): boolean {
  if (!assigneeId) return false
  return assigneeId !== currentUserId
}

/**
 * Does tapping the leading control open the options sheet rather than
 * completing the task?
 *
 * THREE conditions, OR'd (tasks 036ef139, AWTD-877, AWTD-919):
 *
 *   the mark is not a  a tap completes a CHECKBOX; "U" and an avatar are not
 *   CHECKBOX           checkboxes and must not finish anyone's work (AWTD-919)
 *
 *   the task is on a BOARD  Jon: "In board view, when in 'list' mode the
 *                         checkbox when tapped should provide the 'status'
 *                         picker (inbox, ready, doing, waiting, done, or
 *                         custom status)"
 *   it is SOMEONE ELSE'S   Jon, for both platforms: "it should give the popover
 *                         to show assignment, complete, priority and status
 *                         options just like in project mode"
 *
 * There used to be a fourth, the user's "project" display mode (task
 * ffa5bbb5). Web removed that layout in ADEV-56; the three above never
 * depended on it and are unchanged.
 *
 * Someone else's task is the condition that holds on EVERY surface, which is
 * why it is checked here rather than per-surface: the row offered nothing at
 * all (its avatar was inert) and details had grown a confirm-on-tap of its own,
 * so the same task behaved three different ways depending on where you met it.
 *
 * ONLY THE ACTION. The MARK still comes from `taskLeadingControlKind`: "the
 * checkbox when tapped" says the checkbox stays on a board. Someone else's
 * task needs no help here — it already wears their photo.
 *
 * The `kind` clause READS that decision without making it, which is why it
 * takes the kind rather than an `assigneeId`. `taskLeadingControlKind` returns
 * 'checkbox' for a COMPLETED unassigned task on purpose — the "U" mark has no
 * checked state to show, and un-completing has to stay reachable in one tap —
 * so asking about the mark preserves that by construction, where asking about
 * the assignee would have quietly taken it away.
 */
export function leadingControlOpensOptions({
  onBoard = false,
  isSomeoneElses = false,
  kind = 'checkbox',
}: {
  /** Is this task's list part of a project board? */
  onBoard?: boolean
  /** From `isSomeoneElsesTask`. Absent means it is yours or nobody's. */
  isSomeoneElses?: boolean
  /**
   * The mark `taskLeadingControlKind` actually drew. Absent means a checkbox:
   * callers that predate AWTD-919 must not change behaviour, and every one of
   * them was a checkbox.
   */
  kind?: TaskLeadingControlKind
}): boolean {
  // A tap completes a task only when the mark it lands on is a CHECKBOX.
  if (kind !== 'checkbox') return true
  return onBoard || isSomeoneElses
}

/**
 * Does completing this task ask for confirmation first?
 *
 * IT IS NOT YOURS — that is the whole rule (ADEV-56, widening AWTD-877).
 * Jon: "show confirmation before completing a task that isn't [assigned to
 * me] (including unassigned)."
 *
 * AWTD-877 asked only for SOMEONE ELSE'S task and deliberately let an
 * unassigned one through ("there is nobody the dialog could name"). ADEV-56
 * reverses that half: the question is "is it mine?", not "is it theirs?", so
 * this compares the assignee to the viewer directly rather than asking
 * `isSomeoneElsesTask`, which still (correctly) calls an unassigned task
 * nobody's for the purpose of the MARK and the sheet.
 *
 * - `''` is how the API says unassigned, the same as null — both ask.
 * - An unknown viewer asks: you cannot show the task is yours.
 * - REOPENING never asks (`completed: true`). Undoing a completion takes
 *   nothing away from anyone.
 *
 * Where you are standing does not enter into it (task 43bcc76c's three-
 * coordinate version was the bug).
 *
 * HOW it asks is the surface's (ADEV-977, Jon 2026-12-23): the options sheet says
 * whose task it is in its "Mark as done" row, and that tap completes. A dialog
 * (`useCompletionConfirmation`) is only for someone else's task where no sheet
 * opens. An unassigned task never gets a dialog.
 */
export function completionNeedsConfirmation({
  assigneeId,
  currentUserId,
  completed = false,
}: {
  assigneeId?: string | null
  currentUserId?: string | null
  /** Is the task completed NOW? True means the action is a reopen. */
  completed?: boolean
}): boolean {
  if (completed) return false
  if (!currentUserId) return true
  return assigneeId !== currentUserId
}

export function taskLeadingControlKind({
  assigneeId,
  currentUserId,
  completed = false,
  surface = 'listRow',
}: TaskLeadingControlInput): TaskLeadingControlKind {
  // A completed task shows the checked checkbox WHOEVER holds it (ADEV-147).
  // Neither the "U" mark nor someone else's photo has a checked state, so a
  // finished task assigned to someone else used to look unfinished. Only the
  // mark changes: tapping someone else's task still opens the picker rather
  // than reopening it (`leadingControlOpensOptions`, AITD-375). Mirrored by
  // astrid-core `LeadingControl::for_row`; contracts/fixtures/leading-control.json.
  if (completed) return 'checkbox'

  if (!assigneeId) return 'unassigned'

  if (assigneeId !== currentUserId) return 'avatar'

  // ADEV-457 (Jon, iOS ADEV-455): on a board card an OPEN task of yours wears
  // your photo like everyone else's, so a card never mixes your checkbox with
  // other people's faces. Completed stays the checked box (above). The tap is
  // unchanged: a board card already opens the picker.
  if (surface === 'boardCard') return 'avatar'

  return 'checkbox'
}

/**
 * The priority colour used for the leading control's square border.
 *
 * Six components had defined this switch privately with identical output
 * (project-status-board, task-detail, task-detail-viewonly, TaskManager,
 * mobile-quick-add, public-task-browser). One copy, since "priority-coloured
 * square" is part of the cross-platform contract above.
 */
export function getPriorityColor(priority: number): string {
  // The values are the design tokens' (lib/design/priority.ts), so the square,
  // the pickers and the header cannot disagree, and low follows the brand.
  return priorityColor(priority)
}
