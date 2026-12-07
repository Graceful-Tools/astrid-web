# Recurring review: workflow audit

Follow the protocol in `docs/RECURRING_REVIEWS.md` (lock, read-only, no invented numbers, dedupe,
summary, `RESULT:` line, complete). This file adds what is specific to this review.

## The question

**Where did agent work lose time or fail in the last 7 days, and what single change would
prevent the biggest loss?** The aim, in Jon's words: improve "our process, docs, tests,
guardrails, and code to be more effective … so we can do more work faster", and keep the factory
running without him visiting GitHub.

Losses to look for: runs that ended without a PR, PRs that bounced (red CI, review rework, merge
churn), PRs the ship bot held, tasks stuck in Doing, deploys that needed a correction, commands
agents were refused (hooks, permissions), and work a person had to do that a tool should have.

## Not in scope

- The test suite's own health (flakes, coverage, ratchets): the test suite audit. A flake
  **costing agent time** is yours to count; fixing the test is theirs.
- Code drift (architecture, security, docs): the deep review.
- Board lanes (Ideas / Ready / Doing / Waiting / Done) are settled. Never propose changing them
  or where agent ideas land (Jon, 2026-12-05).

## Commands

Record each output in Numbers, with the delta from the last summary on this task.

```bash
# 1. Throughput and queue health (API, never the database)
npm run fleet:stats
npm run fleet:throughput            # prints the report; do NOT pass --task here

# 2. Merge churn on recently merged agent PRs
npx tsx scripts/measure-merge-churn.ts --limit 30

# 3. What the ship bot held, and why (last 7 days)
gh run list --workflow agent-ship.yml --limit 100 --json databaseId,createdAt,conclusion
#    for runs in the window:
gh run view <id> --log | grep -E "held back|awaits its deploy|handoff stale" | sed 's/^.*Z //' | sort | uniq -c | sort -rn | head -20

# 4. Agent runs that failed or ended without a PR
gh run list --workflow agent-run.yml --limit 100 --json databaseId,createdAt,conclusion,displayTitle
gh run view <id> --log | grep -E "^RESULT:|RESULT: " | tail -3      # for each failed run

# 5. Red CI on agent branches (rework)
gh run list --workflow unit-tests.yml --limit 100 --json headBranch,conclusion,createdAt
gh run list --workflow e2e-tests.yml  --limit 100 --json headBranch,conclusion,createdAt
#    count failures on agent/* branches; read the failing step for the top three

# 6. Refused commands in local sessions. Only on a Mac that has transcripts; skip and say so otherwise.
#    Print hook names and refusal kinds only. Never print a transcript line or any value from one.
F=$(mktemp); find ~/.claude/projects -maxdepth 2 -name '*.jsonl' -path '*astrid*' -mtime -7 > "$F"; wc -l < "$F"
xargs grep -ho 'BLOCKED by [^:"]*' < "$F" | sort | uniq -c | sort -rn | head
xargs grep -hoE 'Permission to use [A-Za-z]+ with command [a-z0-9_-]+' < "$F" | sort | uniq -c | sort -rn | head
xargs grep -hoE 'requires approval' < "$F" | wc -l
```

Then read the board, through MCP `get_tasks` on Astrid Web To-do and the iOS, Windows and
Android boards:
- **Stuck:** tasks in Doing with no claim heartbeat or comment for more than 24 hours.
- **Corrected:** tasks completed in the window (`get_tasks { includeCompleted: true }`, filter on
  `completedAt`) whose comments include "Correction", a second `AWAITING-DEPLOY`, "reopened", or
  a person redoing an agent's step. If `includeCompleted` returns no completed tasks at all, the
  read failed. Report `could not measure` rather than "none".
- **Person-done:** comments where Jon ran a command or edited a file an agent was blocked from.
  Each one is a candidate for a tool, a pre-approved command, or a clearer instruction.

## Standing non-findings

- The secret-dump hook blocking a command that touches env files is working as intended. File
  only if a **safe** command was blocked (a false positive). Name the pattern, never the value.
- `main` ahead of production is expected. Deploys run on a green gate, not on push.
- A workflow-file PR waiting for "Land it" is by design (ADEV-546). File only if it waited more
  than 24 hours without a card reaching Jon.

## What to file

- **Cap:** 3 tasks per run. Rank by agent-hours lost per week, from the numbers above.
- **Prefix:** `[workflow]`.
- **Each task gives** the measured loss (count and runs or tasks as evidence), the root cause,
  the one change (a script, a guardrail test, a doc fix, a pre-approved command, a default), and
  a done-when that the next run's numbers can confirm. "Hook false positives on `ln -s` to
  0/week" is a good done-when; "agents work better" is not.
- Before filing, check the last four summaries. A loss that persists after its fix landed means
  the fix didn't work: reopen or re-file with that evidence, don't file it as new.

## Done when

The summary's Numbers section covers commands 1–6 (or says why 6 was skipped), lists the top
three losses by agent-hours with evidence, and each filed task names the number that should move.
The task is completed with a `RESULT:` line.
