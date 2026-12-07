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

Record each output in Numbers, with the delta from the last summary on this task. `--limit 100`
covers only hours on busy workflows, so every list below is bounded by date instead:
`SINCE=$(date -u -v-7d +%F 2>/dev/null || date -u -d '7 days ago' +%F)` (macOS, then GNU).
If 1 fails for missing credentials, report `could not measure` (protocol step 5).

```bash
# 1. Throughput and queue health (API, never the database)
npm run fleet:stats
ASTRID_THROUGHPUT_TASK_ID= npm run fleet:throughput   # empty var: print only, never comment on the standing task

# 2. Merge churn on recently merged agent PRs
npx tsx scripts/measure-merge-churn.ts --limit 30

# 3. What the ship bot held, and why (last 7 days)
gh run list --workflow agent-ship.yml --limit 1000 --created ">=$SINCE" --json databaseId,conclusion \
  --jq '.[] | select(.conclusion=="success" or .conclusion=="failure") | .databaseId' > /tmp/wa-ship.txt
#    cancelled runs were superseded; read success and failure only. Count each hold ONCE per run
#    (a run repeats its lines), with a loop, not xargs (the inline command gets too long):
while read id; do gh run view "$id" --log | grep -oE '#[0-9]+ held back — [^—]{0,80}|ADEV-[0-9]+ awaits its deploy' | sort -u; done < /tmp/wa-ship.txt | sort | uniq -c | sort -rn | head -20

# 4. Agent runs that failed or ended without a PR
gh run list --workflow agent-run.yml --limit 1000 --created ">=$SINCE" --json databaseId,conclusion,displayTitle
#    for each failed run, the real outcome is the first error line (a RESULT: grep also matches the
#    prompt template the run printed):
gh run view <id> --log | grep -m1 '##\[error\]'
#    agent-hours lost: sum the failed runs' job durations
gh run view <id> --json jobs --jq '[.jobs[] | ((.completedAt|fromdate) - (.startedAt|fromdate))] | add'

# 5. Red CI on agent branches (rework)
gh run list --workflow unit-tests.yml --limit 1000 --created ">=$SINCE" --json headBranch,conclusion
gh run list --workflow e2e-tests.yml  --limit 1000 --created ">=$SINCE" --json headBranch,conclusion
#    count failures on agent/* branches; read the failing step for the top three

# 6. Refused commands in local sessions. Only on a Mac that has transcripts; skip and say so otherwise.
#    Count refusal KINDS only. Never print a transcript line or any value from one. Include
#    subagent transcripts (no -maxdepth), and leave out this session's own file, whose commands
#    contain the patterns. Each block can repeat across lines, so read the counts as relative.
F=$(mktemp); find ~/.claude/projects -name '*.jsonl' -path '*astrid*' -mtime -7 -mmin +30 > "$F"; wc -l < "$F"
xargs grep -hoE 'BLOCKED by [^ ]+: [a-z ,/-]{10,70}' < "$F" | sed 's/^BLOCKED by [^ ]*: //' | sort | uniq -c | sort -rn | head
xargs grep -hoE 'Permission to use [A-Za-z]+ with command [a-z0-9_-]+' < "$F" | sort | uniq -c | sort -rn | head
xargs grep -hoE 'requires approval' < "$F" | wc -l
```

Then read the board, through MCP `get_tasks` on Astrid Web To-do and the iOS, Windows and
Android boards:
- **Stuck:** tasks in Doing with no claim heartbeat or comment for more than 24 hours.
- **Corrected:** agent PRs merged in the window whose task needed a correction. Find the tasks
  from the PRs (`gh pr list --state merged --search "merged:>=$SINCE head:agent/" --json number,headRefName --limit 200`,
  task id from the branch name), then read each task's comments with MCP `get_task_comments`
  for "Correction", a second `AWAITING-DEPLOY`, "reopened", or a person redoing an agent's step.
  (`get_tasks { includeCompleted: true }` pages the whole history oldest-first; don't use it.)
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
