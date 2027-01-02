# Recurring reviews

The repeating Astrid tasks that keep the repos and the agent workflow healthy. Each one answers
**one question**, owns that question alone, and keeps its instructions in **one versioned prompt
file** in this repo. The task on the board is only the trigger: its description points here.

Why this shape (ADEV-650, 2026-12-06):
- **Only one task may own each question.** "Audit tests", the deep review's lenses and the
  session audit each covered testing. Each produced findings the others re-found, or skipped
  them assuming someone else had.
- **Instructions live in the repo.** A description typed into a task drifts, can't be reviewed,
  and can't be tested. Prompt files go through PRs, and `tests/rules/recurring-review-prompts.test.ts`
  holds them to the template below.
- **One exception: the market review's instructions are its task's description** (Jon, 2027-01-01).
  This repo is public and product strategy is not. Never copy them, or its proposals, into a file,
  PR or issue. To improve them, edit the description (read it first: an update replaces all of it)
  and say so in the summary. If that task goes missing, ask Jon instead of recreating it from the map.
- **Other agents audit these runs.** A run is judged against its prompt, so the prompt has to
  say exactly what was supposed to happen.

## One schedule, and the latest Opus

**A review is scheduled only by its repeating Astrid task** (Jon, 2027-01-01, ADEV-1697). Never
give it a Claude cloud schedule, a cron entry or a launchd job as well, and don't start a new
review that way: add a row to the map and a trigger task. Four Claude cloud schedules repeated
what these reviews ask. They had no Astrid sign-in, so nothing they found was ever filed. They
are switched off.

**Every review runs on the latest Opus.** Where the model is named depends on who runs it:
- **Cloud runs** name it in full on each `claude -p` line in `.github/workflows/agent-run.yml`.
  That is what changes when a new Opus ships, together with the other workflows and the pinned CLI
  that `tests/rules/cloud-claude-model-adev-1272.test.ts` holds to the same model.
- **The Mac loop** (`scripts/fixall-mac-loop.sh`) uses the `opus` alias, which follows by itself.

## The map

| Task title (Astrid Web To-do) | The one question | Prompt | Cadence | Needs |
|---|---|---|---|---|
| `[recurring] Production advisories` | Is anything we ship carrying a known advisory? | [`scripts/recurring/production-advisories.prompt.md`](../scripts/recurring/production-advisories.prompt.md) | weekly | any harness with npm and network |
| `[mac] [recurring] Deep review — both repos` | Has the code drifted from our security, architecture, contract, performance, hygiene or documentation rules? | [`scripts/weekly-deep-review.prompt.md`](../scripts/weekly-deep-review.prompt.md) | weekly | a Mac session (the iOS localization check needs macOS); it clones the other repos itself; production traffic needs Jon's interactive MacBook |
| `[recurring] Test suite audit` | Is the test suite catching regressions cheaply, and where is it not? | [`scripts/recurring/test-suite-audit.prompt.md`](../scripts/recurring/test-suite-audit.prompt.md) | weekly | `gh` (run history); the cloud worker's allowlist excludes `gh run` |
| `[mac] [recurring] Workflow audit` | Where did agent work lose time or fail last week, and what one change prevents it? | [`scripts/recurring/workflow-audit.prompt.md`](../scripts/recurring/workflow-audit.prompt.md) | weekly | `gh` (run history and logs), local transcripts; a Mac session |
| `[recurring] Rule verification` | Do the shared rules (repeats, permissions, Waiting) hold for inputs nobody wrote a test for? | [`scripts/recurring/rule-verification.prompt.md`](../scripts/recurring/rule-verification.prompt.md) | weekly | the astrid-core checkout with a Rust toolchain; Kani for the proofs (missing is `could not measure`) |
| `[recurring] White label drill` | Could a partner install, upgrade, brand and run agents on what we ship, using only our docs? | [`scripts/recurring/white-label-drill.prompt.md`](../scripts/recurring/white-label-drill.prompt.md) | weekly | `gh` (run history and logs); the runs themselves are GitHub's |
| `[mac] [recurring] Market review` | What should Astrid add, change, simplify or remove next, judging by what people say about similar apps? | the task's own description (private, see above) | weekly, due Saturday | web search, which cloud runs don't have; a Mac session |

### Who owns what, in short

| Topic | Owner | Everyone else |
|---|---|---|
| Dependency advisories in the production tree | Production advisories | skip it |
| Code-level security (authz, injection, secrets in code) | Deep review, lens 1 | skip it |
| Architecture rules, contract drift, caching, static performance, hygiene, docs | Deep review | skip it |
| Test coverage, flaky / dead / weak tests, missing E2E, ratchet budgets | Test suite audit | skip it |
| Agent sessions, CI failures, ship-bot holds, merge churn, hook and permission blocks, board flow | Workflow audit | skip it |
| Whether the shared rules (repeats, permissions, Waiting) hold for inputs no test names: property tests and bounded proofs | Rule verification | skip it |
| The partner path: image, upgrade, release age, white label docs, agents on a partner's server | White label drill | skip it |
| What people want from apps like ours, and what Astrid should add, simplify or remove | Market review | skip it |

A run that notices something owned by another review mentions it in its summary under
"Seen, owned elsewhere" and does not file it.

**Needs** says what a run must be able to do. A harness that lacks part of it (a cloud worker
can't run `gh run` or see sibling repos) still runs the rest, reports each missing part as
`could not measure`, and names the harness in the summary, so the next run on a Mac can fill
the gap.

A review that needs a Mac has `[mac]` at the **start** of its title, the only place
`lib/task-needs.ts` looks, so cloud workers leave it alone. Without it, the 2026-12-25 deep review
ran on a cloud worker with no astrid-ios checkout, skipped most of its lenses and still said OK
(ADEV-1253). The CI Mac takes these between iOS runs, so a review can start some hours late.

## The protocol every recurring review follows

Each prompt adds its own question, commands and filing rules. These steps apply to all of them,
and a prompt may tighten them but never loosen them.

1. **Read first.** `CLAUDE.md`, `ASTRID.md`, this file, then the prompt, from `origin/main`.
   Never run a prompt from memory or from an older copy in the task description. The market
   review is the exception: its task description **is** the prompt, and there is no file to look for.
2. **Claim it atomically** before anything else: MCP `claim_task` in ready mode, or
   `npx tsx scripts/claim-fixall-task.ts <id> ready --agent <mailbox> --list <board-id>`. The claim
   is one conditional update (Ready → Doing), so of two agents exactly one wins. On
   `CLAIM_CONFLICT`, stop: another agent is running this review. A plain status write is not a
   lock (docs/FIXALL_WORKFLOW.md, "Starting → claim it"). A run pulled forward from Waiting moves
   the task to Ready first, then claims. Then comment
   `REVIEW-CLAIM <time from date -u +%FT%TZ> <machine/harness>`; every review uses this marker.
3. **Unattended.** Nobody will answer a question. Make the call, record the assumption in the
   summary, keep going.
4. **Read-only on code.** A review writes Astrid tasks and comments, and nothing else: no
   commits, pushes, merges, deploys, database writes or `npm run predeploy`. The one exception is
   step 12.
5. **Credentials.** Never print a secret, never read the dotenv file with a tool, and never work
   around the secret-dump hook. If a command fails for missing credentials (a sandboxed session
   may not reach Keychain), report it as `could not measure` and carry on.
6. **No invented numbers.** Every number in the summary is the literal output of a command run
   in this session, printed beside it, or it is absent. A failed command is reported as
   ``could not measure: `<command>` failed with `<error>` ``. A budget is a target, not a
   measurement.
7. **Dedupe before filing** (skip this step when there is nothing to file). Load the open tasks on
   every board the review files to, and read the last four summary comments on this task: their
   "Filed" and "Not filed" sections are the record of what was already raised or rejected.
   (MCP `get_tasks { includeCompleted: true }` pages the whole history oldest-first with no title
   filter, so don't use it for this.) Nothing filed may restate an open task, or bring back one
   closed as won't-do. A duplicate is worse than a miss.
8. **Verify before filing.** Re-read every `file:line` you cite, and confirm the finding is not
   a recorded deliberate decision (`ASTRID.md`, the prompt's "Standing non-findings").
9. **File little, file well.** The prompt sets a cap. Zero is a good outcome when nothing is
   wrong; say so plainly. Every task filed:
   - has a title that **states the fix**, not "investigate X" or "audit Y";
   - starts with the review's prefix (e.g. `[test-audit]`);
   - gives evidence (`file:line`, or the command and its output), why it matters, the concrete
     change, and a done-when;
   - goes to **Ready**, assigned to the agent mailbox, priority by impact (3 only for a security
     hole or live breakage). The one exception is the market review: what Astrid should become is
     Jon's call, so its proposals go to Jon's Inbox as Decision cards;
   - is created with MCP `create_task { listId, ... }` (it takes no `agent` field), checking the
     response's `lists` is not empty. Fallback: `npx tsx scripts/create-task.ts "<title>"
     "<description>" -p <n>` (`scripts/file-ios-task.ts` for the iOS board). The scripts set no
     assignee, and `create-task.ts` no status either, so a script-filed task lands in the Inbox:
     follow it with `update_task { statusRole: "ready", assigneeId: "ai-agent-claude" }`.
10. **Summarise, then complete.** Post one comment on the task, in this order:
   1. **Numbers**: every measured value with its command, and the delta from last run.
   2. **Checked**: what ran, and anything that failed to run.
   3. **Filed**: by title, never only by id.
   4. **Not filed**: what you found and deliberately left, and why.
   5. **Seen, owned elsewhere**: one line each, naming the owning review.
   6. **Prompt changes**: the PR from step 12, or "none". For the market review, say that the
      description was edited and why, without quoting it anywhere public.

   End the comment with exactly one line:
   `RESULT: OK — <n> filed, <m> not filed`, `RESULT: PARTIAL — <what was skipped>` or
   `RESULT: FAILED — <why>`. PARTIAL means a whole section of the prompt did not run. This is the
   comment's line; a cloud run's own last line follows `.github/agent-run-prompt.md`.
   Then `update_task { completed: true }`. That rolls the repeat forward. **Read the task back:**
   the rolled-forward occurrence can keep `statusRole: "doing"`, which hides it from every queue.
   If it isn't `waiting`, set `update_task { statusRole: "waiting" }`. Also check that `repeating`
   is not `never` and the due date moved forward. If the series ended, restore the repeat and due
   date from the trigger table, and say so in a second comment. A FAILED run still
   completes: the next occurrence must not be lost to a stuck Doing task. A run pulled forward
   early uses up its slot (the next due date counts from the old one); that is expected.
11. **Check the other triggers.** Before finishing, look for every title in the map on the board
    (`get_tasks` on the Web board; they sit in Waiting between runs). Recreate a missing one from
    the trigger table, due on its next slot, and name it in the summary. Two vanished on
    2026-12-25 and nothing noticed (ADEV-1253). **Never recreate the market review:** its
    instructions would be lost. Ask Jon in the summary instead. Leave a trigger a person closed on purpose closed:
    `closedReason`, or a comment saying so.
12. **Keep the prompt evergreen.** If the prompt is wrong (a command that no longer exists, a
    stale fact, a rule that misfired), file a separate, non-repeating task for the fix, titled
    `[recurring] Fix <review> prompt: <what>`, and do the fix there in a small PR. Don't tie the PR
    to this recurring task: completing the review moves it to Waiting, and the ship bot only
    lands PRs whose task is still in Doing. Link the fix task in the summary. Never silently deviate from the prompt. Either follow it, or change it in the
    open. The market review has no file, so it needs no fix task or PR: edit its description
    (`get_task` first, because an update replaces all of it). Dated facts ("as of …", baselines) belong in the run's summary comment, not in the
    prompt.

## How to audit a recurring review

For an agent checking whether these reviews work:
- **Read the last four summary comments** on the task. Each must end in a `RESULT:` line and
  follow step 10's order. A missing week means the trigger or lock broke: check whether the task
  is stuck in Doing.
- **Sample the filed tasks.** Each must meet step 9. Note any closed as duplicate or won't-do:
  that is the review filing noise.
- **Compare with the prompt.** Every command in the prompt's Commands section should appear in
  the Numbers or Checked part of the summary, or be reported as failed.
- **Look for overlap.** A finding filed by two reviews means the map above is wrong. Fix the
  map and the prompts' "Not in scope" sections together.

## The trigger tasks

All live on **Astrid Web To-do** (`a623f322-4c3c-49b5-8a94-d2d9f00c82ba`). The board has the
`astrid` MCP server in this repo's `.mcp.json`, so an agent here can read and file on every
board.

| | |
|---|---|
| Assignee | none. A task entering Waiting is unassigned by the board's lane rules, and an unassigned Ready task is eligible for any agent queue |
| Priority | 1. A recurring chore at a higher priority pins the top of the board. |
| Repeat | `repeating: "weekly"`, **`repeatFrom: "DUE_DATE"`**, so a late run doesn't drag the slot. If one ever needs a custom weekly pattern, **always give `weekdays`**: without it the series ended on completion (2026-12-06, ADEV-667) |
| Description | the short pointer below, nothing else (the market review holds its full instructions) |

```
<The one question, from the map.>

Run it: read and follow scripts/recurring/<name>.prompt.md on origin/main (protocol:
docs/RECURRING_REVIEWS.md). Do not work from this description.

Done when: the summary comment ends in a RESULT: line and this task is completed, which
rolls it forward.
```

If a trigger task goes missing (protocol step 11), recreate
it from this table, except the market review: ask Jon, because this table doesn't hold its instructions. MCP `create_task` takes `repeating`, `repeatingData` and `repeatFrom`.
