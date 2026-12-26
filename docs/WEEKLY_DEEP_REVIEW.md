# Weekly deep review

A weekly deep pass over **both** Astrid repos — `astrid-web` and `astrid-ios` — across eight
lenses: security, architecture, cross-platform contract drift, caching, production traffic,
performance, hygiene, and documentation. It is read-only on code. Its only side effects are
Astrid tasks and comments.

It superseded the weekly hygiene review, a launchd job covering astrid-web only. That job and
its scripts are retired and deleted (AWTD-1542).

| File | Role |
|---|---|
| `scripts/weekly-deep-review.prompt.md` | **The review. Edit this to change what it does.** |
| `docs/WEEKLY_DEEP_REVIEW.md` | This file — trigger, coordination, verification |
| `.claude/commands/weekly-deep-review.md` | Run it by hand from astrid-web |
| `astrid-ios/.claude/commands/weekly-deep-review.md` | Run it by hand from astrid-ios (the iOS delta) |
| `docs/RECURRING_REVIEWS.md` | The shared protocol, the trigger table, and which review owns which question |

The prompt is **canonical and lives here only**. astrid-ios holds a thin delta that points at
it. This is the same split as `docs/FIXALL_WORKFLOW.md`, for the same reason: the two
`fixall.md` files had drifted by 440 lines. A duplicated review prompt would be worse — drift
means the two boards get findings judged by different rules.

## Trigger: a repeating Astrid task, not a cron

Per `docs/FIXALL_WORKFLOW.md`: *"To make something recurring, give the task a date and a
repeat in Astrid."* Completing the task rolls it to the next occurrence; the server holds it in
`Waiting` until that date and returns it to Ready when due. There is no cron and no launchd job.

### One trigger, on the **Web** board

| | |
|---|---|
| Board | Astrid Web To-do `a623f322-4c3c-49b5-8a94-d2d9f00c82ba` |
| Title | `[mac] [recurring] Deep review — both repos` |
| Assignee | the Claude agent mailbox, the same one as the other recurring reviews |
| Priority | 1 — a recurring chore at priority 3 permanently pins the top of the board |
| Repeat | Weekly, **repeat-from due date** so a late run does not drag the slot |

It is one of the recurring reviews in [RECURRING_REVIEWS.md](./RECURRING_REVIEWS.md), which owns
the trigger table, the shared protocol and the map of which review owns which question.

**Why it moved from the iOS board (ADEV-650, 2026-12-06).** It used to have a driver on the iOS
board and a "do not run" guard on the Web board, because only astrid-ios had the `astrid` MCP
server. astrid-web now has it too (the tracked `.mcp.json`), so an agent here can read and file
on both boards. Two tasks for one review were also what let it disappear: by 2026-12-06 neither
task existed on any board, and nobody noticed. One task is easier to see missing.

**Why one run covers both repos.** Cross-platform contract drift is a *comparison* — you
cannot detect that `RepeatingTaskCalculator` diverged from `astrid-web/types/repeating.ts`
from inside one repo. Splitting the review in half would force both halves to read both
repos, which is two full runs and double filing.

### The failure to expect

Not a double run. **A crashed run leaving the task in `Doing` forever**, which silently skips
every later week. The protocol has a FAILED run complete the task anyway. The workflow audit
lists every task stuck in Doing for more than 24 hours, so a stuck trigger shows up there within
a week.

### Creating the task

MCP `create_task` accepts `repeating`, `repeatingData` and `repeatFrom`, so the trigger can be
recreated from the table above without the UI. Use the description template in
RECURRING_REVIEWS.md.

## Why this is not a cron job, and what we learned when it was

The retired launchd job left two machine facts worth keeping.

**launchd must invoke node, not zsh.** The job ran through
a small node shim (`run-weekly-hygiene-review.mjs`, since deleted) rather than pointing straight at the shell script,
because a `/bin/zsh` launched by launchd has **no TCC access to `~/Documents`** and dies at
the first `git` call with `fatal: Unable to read current working directory: Operation not
permitted`. `/opt/homebrew/bin/node` holds a Full Disk Access grant and children inherit it.
Measured:

```
zsh direct read : DENIED
node fs.readdir : OK
node->zsh child : OK
```

Any future scheduled job on this Mac will need this. Pointing launchd at a shell script makes
the job fail silently every week.

**A scheduled job must not depend on a shared checkout's branch.** The old job ran from a
dedicated worktree that it hard-reset to `origin/main` each run, and refused to self-update if
that worktree had local changes rather than destroying someone's work. The Astrid-task trigger
sidesteps this entirely — the agent runs in whatever checkout it is already working in — but
the lesson holds for anything that goes back to a scheduler.

## Changing the review

Edit `scripts/weekly-deep-review.prompt.md`. Nothing else needs to change; both repos read
that one file. Take particular care with three passages that are there because something went
wrong:

- The **`monitor:vercel*` ban** — it posts comments to real Astrid tasks and wrote three
  misleading ones on 2026-08-18.
- The **`weekly-review` ban** — it prints local dev counts under production headings.
- The **deploy-trigger paragraph** — this repo has been wrong about deploy behaviour three
  times in both directions, and an agent acted on each.

## Verification

Do not let the first real run be a Friday against the real boards.

1. **Dry-parse.** Run the prompt with an appended override: "Execute steps 1–3 fully, then
   STOP: print the summary and the tasks you WOULD file. File nothing." This exercises every
   evidence command and gives you the first Numbers table for free.
2. **Prove the filing path without writing.** `npx tsx scripts/file-ios-task.ts "[deep-review]
   test" "test" --dry-run` works. **`scripts/create-task.ts` has no `--dry-run`** — there is a
   task to add one.
3. **Use a scratch board.** Create a list `Astrid Review Sandbox` and override
   `ASTRID_OAUTH_LIST_ID` and `ASTRID_IOS_LIST_NAME` for the test run; both scripts resolve
   their target from env, so this needs no code change. Do not test against a real board with
   a `[test]` prefix — the whole point of the dedupe rule is that the boards stay trustworthy.
4. **Test the trigger.** On the sandbox, create one task due five minutes out with a weekly
   repeat from due date. Run it: confirm it goes to `Doing`, claims, files, completes, and
   **rolls forward**. That also exercises `RepeatingTaskCalculator` — if rollover is wrong, the
   whole trigger mechanism is wrong, and that is worth learning on day one.
5. **Dedupe regression.** Run it twice back to back against the sandbox. The second run must
   file ~zero. If it re-files the same findings with reworded titles, the dedupe instruction is
   too weak.

Finally delete the sandbox list.

The launchd job this review replaced (`cc.astrid.weekly-hygiene-review`) was booted out and
deleted under AWTD-1542. Nothing about it remains to retire.
