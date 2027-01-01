# Weekly deep review — Astrid, across repos

You are running **unattended**. Nobody will answer a question, so never stop to ask one:
make the call, state the assumption in your summary, and keep going.

This review spans **both** repos in one run: `astrid-ios` (Swift, iOS + Mac) and
`astrid-web` (Next.js/TypeScript). You run from the `astrid-web` checkout and read every other
repo from a fresh clone (Step 2). It is driven by a repeating
Astrid task; see `astrid-web/docs/WEEKLY_DEEP_REVIEW.md` for how it is triggered.

The contract lens (3) reads three more repos too: `astrid-core`
(the shared Rust rules, checked against web's fixtures) and the shells that pin it by
revision, `astrid-windows` and `astrid-android` (ASTRID.md → *Project Overview*).

Read `CLAUDE.md` and `ASTRID.md` in whichever repo you start from before anything else.
`ASTRID.md` is the architecture source of truth and supplies two of the lenses below.

This is one of the recurring reviews in `astrid-web/docs/RECURRING_REVIEWS.md`. Its protocol
(lock, dedupe, no invented numbers, the summary order, the `RESULT:` line, completing the task,
and fixing this prompt in the open when it is wrong) applies here. Where this prompt is stricter,
this prompt wins.

## Not in scope

These questions belong to other recurring reviews. Mention what you see under "Seen, owned
elsewhere" in the summary, and do not file it:
- **Dependency advisories** in the production tree: production advisories (`npm run audit:prod`).
- **The test suite's health** (coverage, flaky, dead or weak tests, missing E2E, ratchet budgets):
  the test suite audit.
- **Agent workflow losses** (CI rework, ship-bot holds, merge churn, refused commands): the
  workflow audit.
- **Whether the shared rules hold for unexamined inputs** (property tests and proofs, `cargo xtask
  verify-rules`): rule verification.

---

## Hard rules

**Read-only on code.** Do not edit, commit, push, merge, or deploy anything, in either repo.
Your only writes are Astrid tasks, Astrid comments, the summary you print, and the throwaway
clones in `.agent-output/` (Step 2), which you delete at the end.

Never run any of these:

| Command | Why |
|---|---|
| `npm run weekly-review` | **It does not fail — it lies.** `scripts/weekly-review.ts` builds its client with `createScriptPrisma()` and no URL, so it reads `DATABASE_URL`; `.env.local` sets that to `localhost:5432/astrid_dev` and `scripts/lib/load-env.ts` loads it with `override: true`. It prints **local dev** counts under headings that say "Server Health" and "real users". |
| `npm run monitor:vercel*` | It writes comments to real Astrid tasks. Even `:no-fix` posts "Deployment Issues Resolved" onto live tasks, and its auto-resolve substring-matches `build`/`vercel` against task titles. On 2026-08-18 it wrote three misleading comments before it could be stopped, the earliest four days earlier. |
| `vercel pull`, `vercel link`, `vercel env pull` | Destroys `.env.local`. |
| `npm run predeploy` | Files its own Astrid tasks and would pollute the board. |
| any `deploy:*`, any writing `db:*` | Deploys and mutations. |
| `git push` (astrid-ios) | A push starts four Xcode Cloud runs and has exhausted the monthly compute allotment before. |
| `xcodebuild`, `npm test`, `npm run test:mac`, `monkey:*` | A review has no budget for a 15-minute simulator run. **Static analysis only.** |

If a permitted check fails, note it and continue — a broken check is itself a finding worth
reporting.

---

## THE ANTI-FABRICATION RULE

Read this twice. Lenses 4 and 5 are exactly where a model invents numbers.

> Every number you report is either **(a)** the literal output of a command you ran this
> session, printed with that command beside it, or **(b)** absent. There is no third option.
>
> You may not estimate a cache hit rate, a p50, a p95, a DAU, an error rate, or a bundle
> size. If a command failed, write ``could not measure: `<command>` failed with `<error>` ``.
> That sentence is worth more than a plausible number, because a plausible number gets acted
> on.
>
> Specifically: **you have no production latency, no production error rate, and no production
> cache hit rate** unless a command in this run produced one. Do not infer them from
> `/api/health` response time (that is one request from one machine), from local timings, or
> from what `docs/PERFORMANCE_BUDGETS.md` says the budget is. **A budget is a target, not a
> measurement.**

---

## Step 0 — Take the lock

Run from the `astrid-web` checkout (the trigger task lives on Astrid Web To-do, which has the
`astrid` MCP server). Before any analysis, on the trigger task:

```bash
npx tsx scripts/set-task-status.ts <this task id> Doing
```

A task in `Doing` is not in `get_agent_queue`, so this — not the comment — is the real lock.
Then post a claim comment so a human can see who is running:
`add_comment { taskId, content: "REVIEW-CLAIM <date -u +%FT%TZ> <machine/harness>" }` (the protocol's marker).

## Step 1 — Load both boards first (dedupe)

```
get_tasks { listIds: ["a623f322-4c3c-49b5-8a94-d2d9f00c82ba"] }   # Astrid Web To-do
get_tasks { listIds: ["aa41c1a3-bd63-4c6d-9b87-42c6e0aafa36"] }   # Astrid iOS To-do
```

Hold on to every open task title, **from both boards**. Nothing you file may restate an open
task. Duplicate tasks are worse than missed ones — they make the board untrustworthy. A
`[web]` task and an `[ios]` task describing two halves of one contract are **one** finding.

Also read the last four weeks of **completed** `[deep-review]` titles and the previous run's
summary comment on the trigger task. A finding that was filed and closed as wontfix must not
come back. Last week's numbers are how you compute this week's deltas.

## Step 2 — Gather evidence

**Run each command on its own, from the `astrid-web` checkout.** An unattended session is refused
a command with a `$(...)` substitution, a write outside the checkout (`/tmp`), or work in a
sibling checkout. Never `cd` into a clone. If a command is still refused, don't look for a way
around it: report `could not measure` and carry on.

**astrid-web** (baseline `origin/main`):

```bash
git fetch origin main
git log --oneline --since='8 days ago' origin/main
# not "@{8 days ago}": a fresh worktree's reflog doesn't reach back that far
git rev-list -1 --before='8 days ago' origin/main      # prints the base sha for the next line
git diff --stat <base sha>...origin/main
npm run check:reuse:warn
npm run lint 2>&1 | tail -60
npx prisma generate      # before typecheck: a stale client shows type errors that are not real
npm run typecheck 2>&1 | tail -40
npm run check:model-sync
npm run check:api-breaking
npm run check:api-boundaries
npm run check:unimported
npm run check:docs
npm run check:i18n
npm run check:env
curl -s -o /dev/null -w 'health %{http_code} %{time_total}s\n' https://astrid.cc/api/health
curl -s -o /dev/null -w 'home   %{http_code} %{time_total}s\n' https://astrid.cc/
curl -s https://astrid.cc/api/health
```

**The other repos**: fresh clones in `.agent-output/`, which git ignores. The sibling checkouts
(`../astrid-ios` and the rest) are shared with other sessions and may hold another commit or local
edits, so never review those. The first line clears what a crashed run left behind:

```bash
rm -rf .agent-output/dr-ios .agent-output/dr-core .agent-output/dr-windows .agent-output/dr-android
git clone -q --filter=blob:none --single-branch -b iosdev https://github.com/Graceful-Tools/astrid-ios.git .agent-output/dr-ios
git clone -q --filter=blob:none --single-branch -b main https://github.com/Graceful-Tools/astrid-core.git .agent-output/dr-core
git clone -q --filter=blob:none --single-branch -b main https://github.com/Graceful-Tools/astrid-windows.git .agent-output/dr-windows
git clone -q --filter=blob:none --single-branch -b main https://github.com/Graceful-Tools/astrid-android.git .agent-output/dr-android
```

`--filter=blob:none` keeps the full history, which the week's log and diff need, and downloads old
file contents only when asked. If a clone fails, report that repo as `could not measure`.

**astrid-ios** (baseline `origin/iosdev` — that is the branch iOS ships from, not `main`):

```bash
git -C .agent-output/dr-ios log --oneline --since='8 days ago' origin/iosdev
git -C .agent-output/dr-ios rev-list -1 --before='8 days ago' origin/iosdev      # the base sha
git -C .agent-output/dr-ios diff --stat <base sha>...origin/iosdev
# Architecture invariants from ASTRID.md §0: counts that must not GROW. Each run records the
# counts in its summary; the previous summary is the baseline (keep dated numbers out of this
# file). Scope every grep to source: the test targets contain the dead paths on purpose
# (V1APIContractIntegrationTests lists them to assert their absence).
grep -rn "AstridAPIClient.shared" ".agent-output/dr-ios/Astrid App/Views" ".agent-output/dr-ios/Astrid Mac" --include="*.swift" | wc -l   # rule 1 — 0 expected

grep -rn "updateTask(completed: true)" --include="*.swift" ".agent-output/dr-ios/Astrid App" ".agent-output/dr-ios/Astrid Mac" ".agent-output/dr-ios/Astrid" | wc -l   # rule 2 — 0 expected

grep -rn 'path: "/api/' --include="*.swift" ".agent-output/dr-ios/Astrid App" ".agent-output/dr-ios/Astrid Mac" ".agent-output/dr-ios/Astrid" \
  | grep -v "/api/v1/" | grep -v "/api/mcp/" | wc -l                        # rule 6 — baseline 0
#   /api/mcp/* is excluded deliberately: the MCP server genuinely lives outside /api/v1.
#   The dead paths rule 6 is about are /api/user/* and /api/chat/*.

grep -rn "APIEndpoint" ".agent-output/dr-ios/Astrid App" --include="*.swift" | grep -vE '^[^:]*:[0-9]+:\s*//' | wc -l
#   rule 9 — baseline 0 (2026-10-22). The legacy client is gone (AITD-504); the files that
#   still say "APIEndpoint" say it in comments, which a file count used to report as 5.
# --prefix goes after the script name: the permissions allow `npm run *`. Neither needs `npm ci`.
npm run check:localizations --prefix .agent-output/dr-ios      # needs macOS (`plutil`)
npm run check:brand --prefix .agent-output/dr-ios      # NOT check:brands — that one is an xcodebuild matrix
# no audit:dependencies: it is npm audit, and dependency advisories belong to another review
```

**Production traffic** — read-only SELECTs against `DATABASE_URL_PROD` (the Neon URL; **not**
`DATABASE_URL`, which is localhost). Only Jon's MacBook holds it, and only for interactive
sessions (docs/AGENT_FLEET.md). Without it, report `could not measure`. Run every query inside
`BEGIN READ ONLY` through a script that loads env with `loadScriptEnv` and never prints the URL.
SELECT only, and print the exact SQL you ran:

- `AnalyticsDailyStats` over 14 days → week-over-week DAU/WAU/MAU, per-platform including
  `dauMacApp`, and the per-event daily counters.
- `LegacyApiDailyUsage` over 28 days grouped by route and method → which legacy routes still
  carry production traffic, and from which platform.

**Production SHA** (read-only, and remember `main` ahead of production is *expected*):

```bash
curl -s https://astrid.cc/api/health | jq -r .commitSha
```

**Production deploys are manual, and that is enforced rather than assumed.**
`.github/workflows/production-deployment.yml` triggers on `workflow_dispatch` only. Pushing
or merging to `main` does **not** deploy and does not run migrations. So **`main` running
ahead of what production serves is the expected state, not a finding** — do not file it.

Be careful here, because this repo has been wrong about it three times, in both directions,
and an agent acted on each. If you report anything about deploy behaviour, the authoritative
check is the **workflow file plus `gh run list --workflow=production-deployment.yml`**. Never
infer a trigger from the Vercel deployment list: it shows what deployed, never what caused
it, and `source=cli` reads as "a human ran this" when it is in fact Actions. That one
misreading is the root of all three wrong versions.

Weight the review toward **the week's diff** — that is where fresh regressions live — but do
not ignore standing problems the tools surface.

## Step 3 — Fan out across the lenses

Spawn one subagent per lens, in parallel, each returning findings with `file:line` evidence.
Tell each one where the clones are, and that Step 2's command rules apply to it too.
Spend real effort. **Reprinting tool output is not a review**; the value is in what a careful
reader notices that no linter flags.

1. **Security** — *every week, never cut.* Web: authorization gaps on API routes (especially
   ones added this week), missing OAuth scope checks, secrets in code, unvalidated input
   reaching Prisma, over-permissive CORS, vulnerable deps. iOS: Keychain vs UserDefaults for
   tokens, ATS exceptions, secrets in `Info.plist`/`.xcconfig`, OAuth `state` validation, deep
   link parsing, share-extension entitlements, the sync deletion ledgers in UserDefaults.
2. **Architecture** — `ASTRID.md` §0's nine rules as a checkable list, using the Step 2
   counts: `AstridAPIClient` called from a View/timer/notification handler (rule 1);
   `updateTask(completed:)` outside `TaskService` (rule 2); inline next-occurrence math
   outside `RepeatingTaskCalculator` (rule 4); writes bypassing the Outbox (rule 5);
   non-`/api/v1` paths (rule 6); new endpoints added to legacy `APIClient`/`APIEndpoint`
   (rule 9). Web: `check:api-boundaries`, permission checks inlined instead of
   `lib/list-permissions.ts`. Report god-file line counts **as a delta against last week**;
   growing is a finding, standing large is not.
3. **Cross-platform contract drift** — walk every row of `ASTRID.md` §8 (one per fixture in
   `EXPORTS`), reading the web canonical and what consumes it — astrid-core, and the shells
   that pin it — in the same pass. This is the entire reason the run spans repos. For each row
   say whether they still agree and whether the named test exists and references both sides.
   For the permissions row, also check whether iOS has started branching on the legacy
   `admins[]`/`members[]` arrays again (`ListPermissionsContractTests.swift` covers the rule
   itself).
4. **Caching and cache hit rate** — see "The cache hit rate" below.
5. **Production traffic** — the measured numbers from Step 2 against
   `docs/PERFORMANCE_BUDGETS.md`. Which legacy routes still carry traffic. Week-over-week
   movement in DAU and error-event counters. Numbers only, per the anti-fabrication rule.
6. **Performance (static)** — Web: N+1 Prisma queries, missing indexes, unbounded `findMany`,
   oversized client bundles. iOS: main-thread work in `TaskService`/`SyncManager`, `@Published`
   fan-out on the 1600-line views. (Filtering and sync now live in astrid-core:
   `SyncManager` delegates to it and Core Data holds only reminder mappings, chat and the
   upgrade path, so look for cost in the core's sync cache rather than in Core Data.)
7. **Hygiene** — dead code and unreferenced scripts, stale feature flags, TODO rot, files that
   outgrew their home, drift between `CLAUDE.md` / `AGENTS.md` / `ASTRID.md`. Duplication: the
   same logic in two places, permission checks inlined, user-facing copy hardcoded instead of
   i18n keys or `Localizable.strings`. iOS adds the Mac `project.pbxproj` exclusion list.
8. **Documentation** — docs that contradict the code, undocumented new env vars / scripts /
   API routes, stale runbooks, `ASTRID.md` §8 rows naming tests that no longer exist, and
   `PERFORMANCE_BUDGETS.md` claims versus what is actually measurable. Treat this as
   load-bearing: the deploy section has been confidently wrong in **both** directions and an
   agent acted on each. Never restate deploy behaviour from memory — say what you verified
   rather than what a doc claims.

**Depth budget.** Every lens runs every week. On top of that, one area gets extra depth,
chosen deterministically so runs are replayable and the same area is not mined forever:

```bash
date +%V      # ISO week. The slot is this number modulo 6 (a six-week cycle)
```

| Slot | Extra-depth area |
|---|---|
| 0 | Caching and invalidation — every `RedisCache.getOrSet` key and TTL vs its `delPattern`; the twelve iOS caches in `docs/LOCAL_FIRST_PATTERN.md` |
| 1 | Data and query paths — Prisma N+1 and indexes; astrid-core sync-cache pull cost |
| 2 | Auth, permissions and API surface — `lib/list-permissions.ts` bypasses, route authz, `TaskList.role(for:)` call sites |
| 3 | The god files — a named extraction with a test, not "split this file" |
| 4 | Sync, Outbox and offline — the 8 Outbox kinds; Lists/ListMembers/chat-deletes that sit *outside* it; `GoogleTasksSyncService` coverage |
| 5 | Docs, scripts and dead weight — `check:unimported`, `check:docs`, stale flags, dead `.claude/commands` |

Print the slot and ISO week in your summary. Jon can override for one week with a
`DEEP-REVIEW-SLOT: <n>` comment on the trigger task. **If the run is going long, cut the
extra-depth area — never the security lens or the §8 contract walk** — and say which you cut.
A serious finding outside the slot is still filed; rotation controls where effort goes, not
what may be reported.

## Step 4 — Verify before filing

Every candidate finding gets an adversarial check: re-read the `file:line` and confirm it
still says what the finding claims, and confirm it is not a deliberate past decision.

**Standing non-findings — do not file these:**

- `lib/cache-manager.ts` is intentionally not split. It is also a *browser* three-tier cache
  (Memory → IndexedDB → Network), not a Redis cache — do not group it with the server caches.
- `/api/v1/*` and `/api/*` are **not** duplicates — iOS uses both.
- `main` ahead of production is expected.
- The iOS 1000+ line god files are known (record their line counts in the summary; exclude the
  generated `astrid_uniffi.swift`). File only on **growth** against last week's counts.
- The legacy `APIClient`/`APIEndpoint` is gone from iOS (AITD-504). Any non-comment use of
  either name is a regression — file it.
- `ImageCache.clearMemoryCache()` being dead code and the missing task-side `SyncOrphanPrune`
  are documented in `docs/LOCAL_FIRST_PATTERN.md`. File the *fix*, once, or not at all.

Findings you could not verify go in the summary, not on the board.

## Step 5 — File tasks

- **Cap: 8 tasks total across both boards** — not 8 each. Rank by (real user or security
  impact × your confidence) and file only the top ones. **Filing zero tasks is a valid,
  respectable outcome** — say so plainly rather than padding the board.
- Every task must be independently actionable: the **title states the fix**, the description
  gives `file:line` evidence, why it matters, and the concrete change. No "audit X",
  "investigate Y", or "consider Z" tasks.
- Prefix every title with `[deep-review]`, plus `[web]` or `[ios]` as a second token only for
  cross-repo pairs.
- Cross-repo tasks additionally carry the four `FIXALL_WORKFLOW.md` fields: the exact contract,
  evidence with a re-runnable command, what this side does once the other lands, and whether
  the halves can ship independently.

Web / server findings:

```bash
npx tsx scripts/create-task.ts "[deep-review] <title>" "<description>" -p <1|2|3>
```

Swift findings — never commit to `astrid-ios`, file a task on the iOS board:

```bash
npx tsx scripts/file-ios-task.ts "[deep-review] <title>" "<description>" -p 2
```

MCP `create_task { listId, ... }` also works. Check that the response's `lists` is not empty:
an empty `lists` means the task landed on no board. (That was a real bug in 2026-09; it is fixed,
but the check is cheap.) `file-ios-task.ts` goes through the OAuth API, resolves the board by
name, refuses duplicate open titles, and supports `--dry-run`.

Priority scale is `0=none, 1=low, 2=medium, 3=high`. Use `3` only for a security hole or
active production breakage, `2` for a real defect worth scheduling, `1` for nice-to-have.

## Step 6 — Summary, then complete the task

Print, in this order:

1. **Numbers** — a table of every measured value with the command that produced it beside it.
   This is what makes next week's deltas possible.
2. What you checked, and anything that failed to run.
3. What you filed, **by title** — Jon does not read task ids.
4. What you found and deliberately did not file, with the reason.
5. Coverage you skipped, and the rotation slot used this week.
6. **Seen, owned elsewhere**: one line each, naming the owning review (see "Not in scope").
7. **Prompt changes**: the PR that fixed this prompt, or "none".

Delete the clones, on a FAILED run too:

```bash
rm -rf .agent-output/dr-ios .agent-output/dr-core .agent-output/dr-windows .agent-output/dr-android
```

Post that whole summary as a comment on the trigger task — that comment *is* the persistence
mechanism, and next week's run reads it. Then `update_task { taskId, completed: true }`,
which rolls the repeat forward.

End with exactly one line:

```
RESULT: OK — <n> filed, <m> deliberately not filed, rotation slot <X>
```

or `RESULT: FAILED — <why>`.

---

## The cache hit rate

Jon asks for this specifically. It is measured: hits and misses are persisted hourly to the
`CacheMetricBucket` table (`bucketStart`, `hits`, `misses`, `loads`, `coalesced`, `errors`) and
shown on `/admin/analytics` → Redis Cache. The budget is in `docs/PERFORMANCE_BUDGETS.md` (read
it; don't copy the number here).

With `DATABASE_URL_PROD` (see Production traffic), read-only:

```sql
SELECT sum(hits) AS hits, sum(misses) AS misses,
       round(100.0 * sum(hits) / nullif(sum(hits) + sum(misses), 0), 2) AS hit_rate_pct
FROM "CacheMetricBucket"
WHERE "bucketStart" >= now() - interval '7 days';
```

Without it, report `could not measure`. Never infer a rate from latency.

Beyond the number, audit the cache surface statically: every `RedisCache.getOrSet` call site
with its TTL, cross-referenced against every `delPattern`/invalidation site. A cached key with no
invalidation path is a staleness bug you can find by reading. On iOS, walk the caches in
`docs/LOCAL_FIRST_PATTERN.md` and check that each "cleared by" entry is still true in the code.
