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
- **Other agents audit these runs.** A run is judged against its prompt, so the prompt has to
  say exactly what was supposed to happen.

## The map

| Task title (Astrid Web To-do) | The one question | Prompt | Cadence |
|---|---|---|---|
| `[recurring] Production advisories` | Is anything we ship carrying a known advisory? | [`scripts/recurring/production-advisories.prompt.md`](../scripts/recurring/production-advisories.prompt.md) | weekly |
| `[recurring] Deep review — both repos` | Has the code drifted from our security, architecture, contract, performance, hygiene or documentation rules? | [`scripts/weekly-deep-review.prompt.md`](../scripts/weekly-deep-review.prompt.md) | weekly |
| `[recurring] Test suite audit` | Is the test suite catching regressions cheaply, and where is it not? | [`scripts/recurring/test-suite-audit.prompt.md`](../scripts/recurring/test-suite-audit.prompt.md) | every 2 weeks |
| `[recurring] Workflow audit` | Where did agent work lose time or fail last week, and what one change prevents it? | [`scripts/recurring/workflow-audit.prompt.md`](../scripts/recurring/workflow-audit.prompt.md) | weekly |

### Who owns what, in short

| Topic | Owner | Everyone else |
|---|---|---|
| Dependency advisories in the production tree | Production advisories | skip it |
| Code-level security (authz, injection, secrets in code) | Deep review, lens 1 | skip it |
| Architecture rules, contract drift, caching, static performance, hygiene, docs | Deep review | skip it |
| Test coverage, flaky / dead / weak tests, missing E2E, ratchet budgets | Test suite audit | skip it |
| Agent sessions, CI failures, ship-bot holds, merge churn, hook and permission blocks, board flow | Workflow audit | skip it |

A run that notices something owned by another review mentions it in its summary under
"Seen, owned elsewhere" and does not file it.

## The protocol every recurring review follows

Each prompt adds its own question, commands and filing rules. These steps apply to all of them,
and a prompt may tighten them but never loosen them.

1. **Read first.** `CLAUDE.md`, `ASTRID.md`, this file, then the prompt, from `origin/main`.
   Never run a prompt from memory or from an older copy in the task description.
2. **Take the lock.** Move the task to Doing (`update_task { statusRole: "doing" }` or
   `npx tsx scripts/set-task-status.ts <id> Doing`) **before** anything else, then comment
   `REVIEW-CLAIM <ISO time> <machine/harness>`. A task in Doing is out of every agent queue.
3. **Unattended.** Nobody will answer a question. Make the call, record the assumption in the
   summary, keep going.
4. **Read-only on code.** A review writes Astrid tasks and comments, and nothing else: no
   commits, pushes, merges, deploys, database writes or `npm run predeploy`. The one exception is
   step 10.
5. **No invented numbers.** Every number in the summary is the literal output of a command run
   in this session, printed beside it, or it is absent. A failed command is reported as
   ``could not measure: `<command>` failed with `<error>` ``. A budget is a target, not a
   measurement.
6. **Dedupe before filing.** Load the open tasks on every board the review files to, plus the
   last four weeks of completed tasks with this review's prefix and the previous run's summary
   comment on this task. Nothing filed may restate an open task, or reopen one closed as
   won't-do. A duplicate is worse than a miss.
7. **Verify before filing.** Re-read every `file:line` you cite, and confirm the finding is not
   a recorded deliberate decision (`ASTRID.md`, the prompt's "Standing non-findings").
8. **File little, file well.** The prompt sets a cap. Zero is a good outcome when nothing is
   wrong; say so plainly. Every task filed:
   - has a title that **states the fix**, not "investigate X" or "audit Y";
   - starts with the review's prefix (e.g. `[test-audit]`);
   - gives evidence (`file:line`, or the command and its output), why it matters, the concrete
     change, and a done-when;
   - goes to **Ready**, assigned to the agent mailbox, priority by impact (3 only for a security
     hole or live breakage);
   - is created with MCP `create_task { listId, ... }`, checking the response's `lists` is not
     empty, or with `npx tsx scripts/create-task.ts "<title>" "<description>" -p <n>`
     (`scripts/file-ios-task.ts` for the iOS board).
9. **Summarise, then complete.** Post one comment on the task, in this order:
   1. **Numbers**: every measured value with its command, and the delta from last run.
   2. **Checked**: what ran, and anything that failed to run.
   3. **Filed**: by title, never only by id.
   4. **Not filed**: what you found and deliberately left, and why.
   5. **Seen, owned elsewhere**: one line each, naming the owning review.
   6. **Prompt changes**: the PR from step 10, or "none".

   End the comment with exactly one line:
   `RESULT: OK — <n> filed, <m> not filed` or `RESULT: FAILED — <why>`.
   Then `update_task { completed: true }`. That rolls the repeat forward. A FAILED run still
   completes: the next occurrence must not be lost to a stuck Doing task.
10. **Keep the prompt evergreen.** If the prompt is wrong (a command that no longer exists, a
    stale fact, a rule that misfired), fix the prompt file in a small PR on
    `agent/<harness>/<this task id>-prompt`, link it in the summary, and hand it to the ship bot
    as usual. Never silently deviate from the prompt. Either follow it, or change it in the
    open. Dated facts ("as of …", baselines) belong in the run's summary comment, not in the
    prompt.

## How to audit a recurring review

For an agent checking whether these reviews work:
- **Read the last four summary comments** on the task. Each must end in a `RESULT:` line and
  follow step 9's order. A missing week means the trigger or lock broke: check whether the task
  is stuck in Doing.
- **Sample the filed tasks.** Each must meet step 8. Note any closed as duplicate or won't-do:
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
| Assignee | the Claude agent mailbox (`ai-agent-claude`), so one mailbox sweeps them in order |
| Priority | 1. A recurring chore at a higher priority pins the top of the board. |
| Repeat | weekly (the test suite audit: custom, every 2 weeks), **repeat from due date**, so a late run doesn't drag the slot |
| Description | the short pointer below, nothing else |

```
<The one question, from the map.>

Run it: read and follow scripts/recurring/<name>.prompt.md on origin/main (protocol:
docs/RECURRING_REVIEWS.md). Do not work from this description.

Done when: the summary comment ends in a RESULT: line and this task is completed, which
rolls it forward.
```

If a trigger task goes missing (the deep review's did, unnoticed, before 2026-12-06), recreate
it from this table. MCP `create_task` takes `repeating`, `repeatingData` and `repeatFrom`.
