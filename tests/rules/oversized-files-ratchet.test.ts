/**
 * RATCHET — task 9377bc2c.
 *
 * Seven files sit above 800 lines, and the reason to pin them now rather than
 * after splitting them is that the splitting is already under way:
 * `components/task-detail/` holds nine extracted components and is still
 * growing, while `components/task-detail.tsx` itself has not gone down. An
 * extraction that runs alongside continued growth in the original nets to
 * nothing, and nobody notices, because there is no number anywhere that says
 * so.
 *
 * So this is a BUDGET PER FILE, not a ban and not a total. A total would let a
 * 900-line file grow by 200 as long as something else shrank — which is exactly
 * the invisible wash this exists to prevent.
 *
 * Two failures are possible, and they mean opposite things:
 *
 *   - a file grew past its budget → do not raise the number. Take the next
 *     piece out of it. The whole point is that "just a bit more" is what got
 *     these files here.
 *   - a file shrank below its budget → good news, and the only failure in this
 *     file that is. Run `npm run sizes:lower` to lock the gain in, or the next
 *     slice silently gives it back. The command never raises a number (ADEV-1475).
 *
 * NEW oversized files fail too. Otherwise the problem simply relocates: a
 * 1,600-line hook split into two 900-line hooks is not progress, and without
 * this check it would read as a clean diff.
 */

import { describe, it, expect } from 'vitest'
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.cwd()

/** Above this, a file needs a recorded budget or it is a new offender. */
const THRESHOLD = 800

/**
 * Line counts as of 2026-09-09, the day this ratchet was added.
 *
 * `npm run sizes:lower` lowers these as extractions land, and rewrites this list
 * in place, so keep one `'file': number,` per line. Raising one is a deliberate
 * edit by hand with a reason in the commit message, not a reflex.
 */
const BUDGETS: Record<string, number> = {
  // The seven the task named.
  // 1661 → 1659: AWTD-1227's add-subtask option did not fit. The options both
  // create entry points take — declared inline and identically, twice — became
  // hooks/task-manager/create-task-options.ts, so the next field is added once.
  // 1543 → 1539: opening a linked task moved to hooks/task-manager/useOpenLinkedTask.ts (ADEV-1322).
  // 1539 → 1537: the public tasks nothing read are no longer fetched or passed on (ADEV-1337).
  'hooks/useTaskManagerController.ts': 1524,
  // 1585 → 1591: AWTD-877 made someone else's task open the options sheet on
  // every surface, and this panel is one of the three that owns a sheet. Six
  // lines — the predicate, the import, and two props — with the rule itself in
  // lib/task-leading-control.ts and the confirmation in its own component. The
  // next change to this file should still take something out.
  // 1591 → 1579: AWTD-1227 added the subtasks section, which this budget
  // refused. Paid for the way this file's neighbours were: what list to CREATE
  // for a task — the privacy and admins a new list inherits, and the POST —
  // went to lib/task-detail/create-list-for-task.ts, following the Lists row
  // that already lives in TaskDetailListsRow.tsx. Smaller than before the
  // feature, and the inheritance rule is now testable on its own.
  // 1477 → 1473: AITD-679 took the board card's in-place `inline` mode out
  // (cards open a callout now) and an unused English `priorityLabels` with it,
  // which more than paid for the callout's arrow.
  // 1463 → 1456: ADEV-71 gave the status picker's Done and the subtasks their
  // confirmation (six lines), paid for by thirteen imports nothing here used.
  'components/task-detail.tsx': 1430,
  'lib/ai-orchestrator.ts': 1547,
  // 1205 → 1199: AWTD-1227 needed four more props on the task-detail pane, and
  // this file renders that pane TWICE — desktop and mobile — with a dozen
  // identical props each. Adding them to one site and not the other is exactly
  // what happened first, and it looks identical in review. The shared props
  // became components/TaskManager/task-detail-pane-props.ts, so the next
  // feature reaches both panes by construction.
  // 1199 → 1197: MainContent takes one `columnCount` instead of three separate
  // layout booleans that had to agree (AWTD-1175).
  // 1197 → 1198: AWTD-1356 moved Sort & Filters into the list header, so its
  // open-state had to come up out of MainContent (the header is a sibling, not
  // a child) and back down to both — seven lines of threading. Six were paid
  // for: the desktop settings pane became DesktopSettingsDetailPane, which also
  // took its visibility condition with it. The seventh is this. Next change to
  // this file takes something out.
  // 1179 → 1172: the Copy List button, typed out here and in MainContent, became
  // TaskManager/CopyListButton when its label moved to the locale files (AWTD-1575).
  // 1172 → 1129: AWTD-1660 put the project board in place of the list view and
  // lays the page out as a board while it is open (seven lines). Paid for by the
  // two sidebar sites, which repeated the same thirty props and differed only in
  // the drawer flag: they now share one object, so the next prop is added once.
  // 1129 → 1128: AITD-679 renders a board card's details as a callout. The
  // render site is five lines; the two pane sites' unused canEdit lookups and
  // MainContent's board-only delete/local-update props paid for it.
  // 1041 → 1037: the two Messages mounts are one element, so Retry was added once (ADEV-1343).
  'components/TaskManagerView.tsx': 1037,
  // 1125 → 1115: the list header's two buttons moved to ListHeaderActions
  // when Sort & Filters gained its own control (task aa4e7eb0).
  // 1115 → 1100: the board-row context memos moved to useBoardRowContext (AWTD-1025).
  // 1088 → 1043: the duplicated view toggles and the system-list filter button
  // became ListViewToggle / ListFilterRow in ListHeaderActions (AWTD-1167).
  // 1043 → 1009: the list description — inline editor, search banner and the
  // preview that opens the dialog — became ListDescriptionBlock, the sibling
  // of the DescriptionDialog it opens (AWTD-1175).
  // 1009 → 1008: AWTD-1356 deleted the divider-line funnel block and the
  // layout gate around it, which more than paid for the header button and the
  // threaded state. Locking the line in.
  // 1008 → 1002: the Copy List button moved to TaskManager/CopyListButton (AWTD-1575).
  // 996 → 990: the board no longer renders TaskDetail itself (AITD-679), so its
  // delete and local-update props stopped passing through here.
  // ADEV-911: an unused Radix Popover import removed.
  // ADEV-1472: what an empty list says is worked out in ListEmptyState.
  // 895 → 876: the filter state's type moved to list-filter-state.ts (ADEV-1560).
  // 876 → 874: two unused icon imports went as the "Filtered" line came (ADEV-1707).
  'components/TaskManager/MainContent/MainContent.tsx': 874,
  'lib/cache-manager.ts': 935,
  // 819 → 797: its two hand-rolled comment inserts and SSE fan-outs went
  // through the comment service (spec §5.2 step 4).
  // 797 → 545: ADEV-1283 moved the api_request tool and the provider loops to
  // lib/astrid-agent/, which paid for failure replies and the delete question.
  // 531: the reply takes the job's payload type instead of restating it (ADEV-1290).
  // 530: the handoff says whether she was mentioned (ADEV-1296).
  // 509: the task context moved to lib/astrid-agent/task-context.ts (ADEV-1364).
  'lib/astrid-agent-runtime.ts': 504,

  // Six more the threshold found that the filing did not list. Recording them
  // is not endorsing them — it is the difference between seven watched files
  // and thirteen.
  //
  // The one worth reading twice is TaskFieldEditors. It came OUT of
  // task-detail.tsx, and it is 1,078 lines: the extraction relocated the
  // problem rather than solving it, which is precisely the failure the
  // new-file check below exists to catch, arriving here as history instead.
  // 1600 → 1698. Raised deliberately, not reflexively: AWTD-777 added the
  // agent-assignment authority check (the credential vulnerability) and
  // AWTD-856 added enum validation at the write choke point. Both belong in
  // this file precisely BECAUSE five write surfaces delegate through it — a
  // check anywhere else would cover one surface and look complete. The next
  // change to this file should take something out.
  // 1698 → 1638: AWTD-887 needed the assignee rule to distinguish a person from
  // an agent, which would have grown this file by thirty lines. The whole
  // decision went to services/assignee-authorization.ts instead, taking the
  // forty lines that were already here with it.
  // 1638 → 1626: AWTD-891 had to make the CREATE path apply the same assignee
  // rules, which is more code here, not less. The gate went to
  // assignee-authorization.ts as `authorizeNewTaskAssignee` and took create's
  // hand-rolled people-check and its existence lookup with it.
  // 1626 → 1614: AWTD-964 taught reopening to put a task back in the lane it
  // was completed from, which is more code here, not less. The stamp, the
  // provenance and the board lane — three decisions that only ever fire
  // together — went to services/task-completion.ts instead, and the board rule
  // itself sits in lib/task-status.ts beside resolveColumnMove.
  // 1614 → 1605: AWTD-1002 hung two dependency side effects off the update and
  // delete paths, which this budget refused. `resolveAssignee` went to
  // services/assignee-authorization.ts to pay for them — the module that
  // already decides who MAY be assigned, and whose own doc comment had named
  // that function since AWTD-891. Who gets assigned by default and who may be
  // assigned at all are one question asked twice.
  // 1605 → 1602: AWTD-1016 made a move mint an identifier as a create does.
  // The best-effort mint went to services/task-identifier-mint.ts, used by both.
  // 1602 → 1601: AWTD-1038 taught the update path reminderTime. The decision
  // of when and what to reschedule moved into lib/reminder-scheduling.ts.
  // 1602 → 1552: AWTD-1040 put the full v1 task on task events. The create
  // path's two broadcasts went to services/task-create-broadcast.ts, and the
  // v1 read to lib/tasks/v1-task-shape.ts beside the GET that owns the shape.
  // 1602 → 1588: AWTD-1035 accepted a client's occurrenceCount, paid for by
  // moving the twice-copied custom repeatingData parse to lib/task-enums.ts.
  // 1588 → 1587: AWTD-1007 clears the column when a task leaves its last board;
  // the whole statusRole write went to services/task-status-role.ts.
  // 1536 → 1509: the include shapes moved to services/task-includes.ts, paying
  // for the TaskBackend seam (spec §5.2 step 8) with room to spare.
  // 1507 → 1499: AWTD-1123 let a create carry its completion fields, decided in
  // services/task-completion.ts; parseTaskDate went to services/task-dates.ts.
  // 1466 → 1448: AWTD-1329 moved the update path's event snapshot and its
  // notify filter into lib/task-event-snapshot.ts (taskEventSnapshot,
  // notifiableUpdateEvents).
  // 1269 → 1268: ADEV-279 added the Pending results step to the update path,
  // paid for by moving the list-membership write to services/task-list-membership.ts.
  // 1249 → 1227: ADEV-1508 moved the add check's select to lib/list-add-permission.ts.
  'services/task.service.ts': 1174,
  // 1078 → 1039: AWTD-945 added the board-state row, which this budget
  // refused. Rather than raise it, the new row went straight into its own
  // TaskDetailBoardStateRow.tsx and the DESCRIPTION row — the largest
  // self-contained block left here — followed it into
  // TaskDetailDescriptionRow.tsx. So the file ends up SMALLER than before the
  // feature, which is what this ratchet is for.
  // 1039 → 914: AWTD-1002 added the "Waiting on" row, and the same answer
  // worked twice. The row is its own TaskDetailBlockersRow.tsx, and the LISTS
  // row — the largest self-contained block left here, with the four helpers
  // that served only it — followed into TaskDetailListsRow.tsx. Smaller than
  // before the feature again.
  // 914 → 897: AWTD-1210 added the project-fields section, and the same answer
  // worked a third time. The PRIORITY row — self-contained, one picker and the
  // icon that served only it — went to TaskDetailPriorityRow.tsx, so the file
  // is smaller than before the feature once more.
  // 895 → 828: the custom-repeat summary went to custom-repeating-summary.ts when
  // it was translated (AWTD-1575) — as sentences per language it no longer fit here.
  'components/task-detail/TaskFieldEditors.tsx': 769,
  'components/oauth-api-tester.tsx': 973,
  // 957 → 688: AWTD-871 needed to add a `requireReady` parameter to the
  // get_agent_queue schema, which pushed this over. The 280-line
  // OAUTH_MCP_TOOLS array moved to mcp/tool-definitions.ts instead of the
  // number moving — the tool schemas are pure declaration and the half that
  // gets edited most, so the next parameter now costs this budget nothing.
  // 688 → 702: AWTD-878 taught this server to sign comments as the agent
  // instead of as the OAuth client's owner. The identity itself lives in
  // mcp/agent-identity.ts — what landed here is the field, the observe() call
  // on the queue response, and the one spread in the comment body.
  // 702 → 609: the MCP OAuth fixes (tasks 11f578e0, 1ae5501e) added a
  // process-level token cache here. Rather than raise the number, the
  // transport moved out: mcp/oauth-api-client.ts holds OAuthAPIClient and
  // mcp/hosted-token-cache.ts the cache, leaving this file the MCP protocol
  // surface. Locking the gain in.
  // 609 → 565: AWTD-963 added a chat read path, which this budget refused. The
  // new code went into mcp/list-chat.ts, and the Zod task schemas — which this
  // file's own comment had flagged as belonging elsewhere for some time —
  // followed into mcp/task-schemas.ts. Smaller than before the feature again.
  // 564 → 553: AWTD-1086's blocker tools live in mcp/blockers.ts behind one
  // dispatch line, and getTaskComments lost its hand-rolled JSON wrapper.
  // Lowered from 552 to 538 to 533 by AWTD-1311: the v1 response shapes moved to
  // mcp/api-shapes.ts when the `agent` field pushed this past its budget, and the
  // mailbox lookup then moved to mcp/agent-identity.ts so the standalone stdio
  // build could still compile it. Taking pieces out, not raising the number.
  // 511: get_lists shapes its answer in lib/lists/find-lists.ts (ADEV-1364).
  'mcp/mcp-server-oauth.ts': 511,
  // 919 → 901: task 10f26dc6 added a card explaining when a manual client is
  // needed at all. Both that card and GRANT_TYPE_OPTIONS — the same question,
  // asked as a form field — moved to components/oauth-client-guide.tsx.
  // 901 → 859: AWTD-962 added a per-connection scope-group affordance, which
  // this budget refused. Rather than raise it, the new dialog went straight
  // into components/oauth-scope-group-dialog.tsx and the EDIT dialog — the
  // most self-contained block left here — followed it into
  // components/oauth-client-edit-dialog.tsx. So the file ends up smaller than
  // before the feature.
  // 859 → 857: AWTD-1513 relabelled "Scopes" as "Edit permissions" and wired
  // the edit dialog to it; the granular editor itself lives in
  // components/oauth-scope-group-dialog.tsx.
  // 773 → 769: ADEV-439 moved the rotate button and its overlap picker out to
  // components/oauth-rotate-secret-dialog.tsx.
  // 767 → 757: ADEV-1221 dropped the client explainer and the second create button.
  'components/oauth-app-manager.tsx': 757,
  // 801 → 791: AWTD-808 moved this off its own Resend client onto the shared
  // transport. Locking the gain in, which is what the slack check is for.
  // 791 → 790: AWTD-1073 escaped the HTML templates and dropped a duplicate
  // branch in formatDueDate.
  'lib/email-reminder-service.ts': 726,
}

/** Product code. Tests and scripts are long for their own reasons. */
const SCANNED = ['app', 'components', 'hooks', 'lib', 'services', 'mcp']

function sourceFiles(dir: string, out: string[] = []): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (/\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

function lineCount(file: string): number {
  return readFileSync(join(ROOT, file), 'utf8').split('\n').length - 1
}

const measured = SCANNED.flatMap(dir => sourceFiles(join(ROOT, dir))).map(file =>
  relative(ROOT, file)
)

describe('oversized files do not grow (task 9377bc2c)', () => {
  it('every budgeted file stays at or under its recorded size', () => {
    const grown = Object.entries(BUDGETS)
      .map(([file, budget]) => ({ file, budget, actual: lineCount(file) }))
      .filter(entry => entry.actual > entry.budget)

    expect(
      grown,
      `These grew past their recorded size:\n` +
        grown.map(g => `  ${g.file}: ${g.actual} > ${g.budget}`).join('\n') +
        `\n\nTake the next piece out of the file rather than raising the number here. ` +
        `"Just a bit more" each time is how they reached these sizes.`
    ).toEqual([])
  })

  it('no budget is left slack after an extraction lands', () => {
    // A budget above the real number has stopped ratcheting: it silently
    // permits giving back exactly as much as was just taken out.
    const slack = Object.entries(BUDGETS)
      .map(([file, budget]) => ({ file, budget, actual: lineCount(file) }))
      .filter(entry => entry.actual < entry.budget)

    expect(
      slack,
      `Good news — these shrank. Run \`npm run sizes:lower\` to lock it in:\n` +
        slack.map(s => `  ${s.file}: ${s.budget} → ${s.actual}`).join('\n')
    ).toEqual([])
  })

  it('no NEW file crosses the threshold, so the problem cannot just relocate', () => {
    // Splitting a 1,600-line hook into two 900-line hooks is not progress, and
    // without this it would read as a clean diff.
    const newOffenders = measured
      .filter(file => !(file in BUDGETS))
      .map(file => ({ file, lines: lineCount(file) }))
      .filter(entry => entry.lines > THRESHOLD)

    expect(
      newOffenders,
      `New files over ${THRESHOLD} lines:\n` +
        newOffenders.map(o => `  ${o.file}: ${o.lines}`).join('\n') +
        `\n\nSplit it, or add it to BUDGETS with a reason if it is genuinely one thing.`
    ).toEqual([])
  })

  it('every budgeted file still exists, so a rename cannot silently drop the budget', () => {
    const missing = Object.keys(BUDGETS).filter(file => !measured.includes(file))

    expect(
      missing,
      `Budgeted files that no longer exist:\n` +
        missing.map(f => `  ${f}`).join('\n') +
        `\n\nIf one was renamed, move its budget to the new path — a deleted key ` +
        `is an unwatched file, not a solved one.`
    ).toEqual([])
  })
})
