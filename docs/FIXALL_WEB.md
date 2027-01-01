# `/fixall` on the web board

**Harness-neutral.** Claude Code, the GitHub Copilot coding agent, Codex and any other
harness working the Astrid Web To-do read this file. Each harness's own adapter
(`.claude/commands/fixall.md`, `AGENTS.md`, `.github/copilot-instructions.md`) adds only
what is particular to that harness, and points here for everything else.

Check the **Ready** list on the Astrid Web To-do and autonomously work every task on it
to completion. Designed to be safe to re-run on a schedule.

## Goal

**Drive the Ready list to empty.** Unlike `/fixstuff`, this does not ask which task to work on
— it takes them in priority order and keeps going until nothing is left, so a scheduled re-run
that finds nothing is a no-op, not busywork. The lanes are not the run's to keep: the Waiting
rules live in astrid-core and the server enforces and settles them (FIXALL_WORKFLOW.md → *The
lanes are the server's*).

## The workflow itself is shared

**Read [docs/FIXALL_WORKFLOW.md](./FIXALL_WORKFLOW.md) — it is the canonical
description** of the queue (board ∩ Ready ∩ assignee ∩ due date), the board etiquette
(`Doing` / `Waiting` on a date or a task / handing back to the Inbox), the per-task loop (strategy comment → branch → RED-GREEN
TDD → gates → report), filing the other repo's half, re-checking after every task, and *The
engagement contract* — the attention inbox that comes back on the same call as the queue, and
where an answer goes once you have one — and *Clarifying Inbox ideas*: after the queue, each
run promotes clear Inbox notes to Ready and asks one Decision on unclear ones (ADEV-227).

That file is shared with astrid-ios because it is one workflow. This file holds only what is
different **on the web board**.

**First, take the working-tree lock** (FIXALL_WORKFLOW.md → *One session per working
tree*), with your harness's own selector. Exit 2 means another live `/fixall` session
owns this checkout — stop, and re-run from your own worktree via
`npm run work:start -- <task-slug> --branch agent/<harness>/<KEY>-<slug>` (the `--` matters:
without it npm keeps `--branch` for itself). It starts the
worktree from a freshly fetched `origin/main`, never the local `main` (AWTD-1520):

```bash
npx tsx scripts/fixall-session.ts acquire --pid $PPID --harness <claude-code|github-copilot|codex>
```

Two cases skip the lock entirely:

- **`ASTRID_FIXALL_LOCK_HELD=1`**: a launcher took the lock with its own pid before
  starting you (`scripts/fixall-loop.sh`, AWTD-971). Do not acquire or release it.
  Acquiring would come back `2`, blocked by your own launcher. Releasing would unlock
  the tree while you are still editing it.
- **`ASTRID_FIXALL_EPHEMERAL=1`**: you are on a fresh runner checkout that no one else
  can touch (FIXALL_WORKFLOW.md → *On an ephemeral runner*).

Then bring in the public requests (FIXALL_WORKFLOW.md → *Public requests come in through the
Inbox*). It files into the Inbox only, so it never adds to this run's queue:

```bash
npm run intake:public
```

Then pull the queue with the identity of the harness that is actually running this
command:

```bash
# GitHub Copilot CLI / Copilot app
get_agent_queue { agent: "copilot", listId: "a623f322-4c3c-49b5-8a94-d2d9f00c82ba", includeUnassigned: true }

# Claude Code
get_agent_queue { agent: "claude", listId: "a623f322-4c3c-49b5-8a94-d2d9f00c82ba", includeUnassigned: true }

# Codex
get_agent_queue { agent: "codex", listId: "a623f322-4c3c-49b5-8a94-d2d9f00c82ba", includeUnassigned: true }

# Queue debugging only (never use the DB):
# Copilot:    scripts/ready-tasks.ts web --harness github-copilot
# Claude Code: scripts/ready-tasks.ts web --harness claude-code
# Codex:       scripts/ready-tasks.ts web --harness codex
```

`agent` never defaults: identify the current runtime, then pass its matching mailbox.
No harness polls another's assignments.
The queue returns Ready tasks assigned to that identity **plus unassigned Ready tasks** on
the board (`assigned: false`) — whichever loop claims one first owns it. Tasks in `Doing`
are never returned: another agent or a person is already on them.

## One task per scheduled run

**If `ASTRID_FIXALL_MAX_TASKS` is set, stop after that many Ready tasks.** The runner here
sets it to `1` per worker, and a `wip: … UNFINISHED, UNVERIFIED` branch tip is a resume point, not a
finished task — docs/FIXALL_WORKFLOW.md → *One task per scheduled run* has the rule and why.
A claim conflict is not a task taken.

## Parallel workers

**Local sessions and N cloud workers run concurrently** on this board (ADEV-26). Each cloud
run is N workers, N = the repo variable `ASTRID_AGENT_WORKERS` (default 3, clamped to
1..10). To change it: `gh variable set ASTRID_AGENT_WORKERS --body <n>`; `1` is the old
single worker. Each worker takes a different task:
`npx tsx scripts/claim-next-fixall-task.ts --agent <mailbox> --list <board-id>` walks the queue
in priority order, moves past a task a peer already claimed (409), and re-reads the live
queue before exiting 3 (`NO_READY_TASK`). So no worker ends `SKIPPED` while an unclaimed
Ready task remains. It also passes over a Ready task whose identifier is in the head branch of
an open PR (ADEV-310): that work exists, and a lapsed lease is no reason to build it twice. A
task sent back to be resumed from that branch (a rework or a release), or one a person has
commented on since the PR opened (ADEV-1408), is still claimed. The
lookups fail open. Slots 2..N claim before setup and hand the task to the session as
`$ASTRID_CLAIMED_TASK`. Slot 1 alone answers the inbox, runs the stale-Doing sweep and
keeps wake state. **Deploys queue**: `production-deployment.yml` runs one at a time
(`concurrency: production-deployment`), and skips a commit production has already moved
past. The full mechanics are in [AGENT_FLEET.md → Parallel workers](./AGENT_FLEET.md#parallel-workers).

## What is different here

- **Cloud workers stop at a verified PR handoff.** `agent-run.yml` runs
  on a schedule (:05/:35, claude-code) and on dispatch (Claude Code or Codex), as N parallel
  workers (*Parallel workers* above). A claude-code run in which any worker reports `RESULT: OK` or `RESULT: PARTIAL` starts the next run itself, up to
  `ASTRID_AGENT_MAX_CHAIN` (default 8) in a row, because GitHub creates only a
  fraction of the scheduled runs. It is how
  Claude works this board; the Mac loop was retired on 2026-10-28 (AWTD-1363). Its preflight reads queue + inbox + lanes,
  refuses non-polling mode, restores bounded wake history, and records outcomes
  even when the harness fails. Cache state has an artifact fallback retained for
  30 days; after retention expires the next run explicitly starts fresh memory.
  A 100-minute harness timeout leaves time for WIP preservation, claim release and
  artifact upload within the 115-minute job (ADEV-338; the prompt tells the agent to push and
  comment by minute 80). A worker reads CI logs with `npm run ci:logs -- --pr <n>`, which reads
  with the job's Astrid Agent CI app token (Actions: Read, ADEV-340/ADEV-364; `--repo Graceful-Tools/astrid-core`
  for core); `gh run` stays off the allowlist. A task titled `[mac]`, or carrying a `NEEDS-MAC:` comment (the handback for a run
  blocked only by its environment, ADEV-363), is skipped by the cloud claim and taken first by
  the local `/fixall`. **The comment holds the task only until the Mac part is done** (ADEV-1689,
  `holdsForMac` in `lib/task-needs.ts`): a newer `Handoff result:` comment from the server, or a
  comment from a person or an agent that starts `MAC-DONE:`, clears it. Any other comment leaves it
  standing, and a newer `NEEDS-MAC:` holds the task again. So a Mac session that did its part but
  leaves work a cloud run can finish comments `MAC-DONE: <what was done>`. No comment clears a
  `[mac]` title; rename the task. The cloud claim also skips a `[dependabot]` task for a repo other than
  astrid-web or astrid-core, which its token cannot push to (ADEV-1420). A Claude usage-limit answer in the token probe makes the worker claim nothing
  and stay green; a refused token files the renewal task due now with a reminder. Force-cancelled/host-lost runs may
  still need the next tick's stale-Doing recovery.
- **astrid-core tasks on an ephemeral runner** (AWTD-1682). Core work belongs to the web
  board (FIXALL_WORKFLOW.md → *astrid-core is worked by web and iOS*), so `agent-run.yml`
  clones `Graceful-Tools/astrid-core` beside the checkout, at `../astrid-core`
  (`$ASTRID_CORE_DIR`). It is a plain `git clone`, not `actions/checkout`, which cannot
  write outside the workspace. Pushes there use the app token through
  `gh auth git-credential`. A dry-run push records `$ASTRID_CORE_PUSH`; without access the
  run fails with an `::error::` naming the missing permission when a candidate is a core
  task, and only warns otherwise. The Rust toolchain (astrid-core's `rust-toolchain.toml`
  channel with clippy, rustfmt and `wasm32-unknown-unknown`, plus a cargo cache) is installed
  only when a queue or attention candidate is titled `[core]` or names astrid-core. The claim
  happens inside the harness, so this is a guess from the candidates. A wrong guess costs a
  minute or two, and cargo still installs the pinned channel on first use. To finish a core task:
  1. work in `../astrid-core` on `agent/<harness>/<TASK-KEY>-<slug>` from its `origin/main`;
  2. run its gate (its CLAUDE.md → *Quality gate*: fmt, clippy, tests, the `cargo xtask check-*`
     commands, the wasm build);
  3. push that branch to astrid-core and open the PR there (`gh pr create --repo
     Graceful-Tools/astrid-core --base main`) with the task link;
  4. comment the PR URL on the task, ending the report with a line of its own:
     `AWAITING-MERGE: Graceful-Tools/astrid-core#<n> <full pushed HEAD sha>`;
  5. leave the task **incomplete in Doing**, assigned to yourself. The release skips a
     current `AWAITING-MERGE` the way it skips `AWAITING-DEPLOY`.

  astrid-core has no deploy, so the ship workflow finishes it: `land-and-deploy.ts
  --core-repo` merges at most one eligible core PR a tick (agent branch, the assignee's own
  current marker naming exactly that PR and head, Doing or Testing, this board, base `main`,
  green checks, a merge commit pinned to the head). Then it completes every task whose PR is
  merged at its recorded head, a PR a person merged included, and comments the merge sha.
  A clean merge of `main` pushed after the marker keeps the handoff, as on web; the bot proves it
  in a temporary bare fetch of the repository, and a merge with a hand edit does not count (ADEV-1482).
  A live core handoff whose PR is `CONFLICTING`, whose required checks finished red, or whose
  marker names another commit than the PR's head (ADEV-1481), goes
  back to Ready under the same rework comment as a web PR (ADEV-741); a job cancelled
  less than 30 minutes ago is not red yet, since core's `rerun-unacquired.yml` may re-run it (ADEV-1345). To stop core PRs colliding in
  `docs/CONTRACTS.md` (recorded choice): a core PR's section names its task (`ADEV-nnn`) and
  does not claim the next D-number; a `merge=union` attribute is a later core change.
  **Nothing waits on the schedule** (ADEV-265). GitHub fires the `:17/:47` cron about every
  6-9 hours, not every 30 minutes, so it is a backstop only. A run starts when an agent PR's
  CI finishes, or when `Agent Run` finishes (a cloud worker may have opened a PR, astrid-core's
  included; core CI cannot start this workflow). A run then dispatches the next one itself:
  at once when it landed a PR and more green ones remain, and after 90 seconds when a handoff's
  CI is still running (`waitingOnChecks`: pending checks, uncomputed mergeability, or `BLOCKED`
  while a check runs). The chain stops after 30 runs; the next CI event starts a fresh one.
  Concurrency is set on the job, not the workflow, so a run whose job is skipped (CI on `main`,
  a Dependabot branch) never replaces the pending run that would land something. That is how
  #999 waited for hours on 2026-11-26.
- **The selected Copilot cloud worker is GitHub's built-in agent**, not a CLI
  replacement. `native-copilot-bridge.yml` has a disabled-by-default schedule,
  explicit exact-board claims, native issue assignment and task/PR comment relay.
  It leaves unassigned work to the existing Claude worker. Its default manual
  dry-run neither claims nor triggers. See [activation and remaining boundaries](./AGENT_FLEET.md#cloud-activation-checklist):
  setup/MCP configuration and an authorized live smoke test remain required.
- **PRs are tested together before any of them merges** (ADEV-1502, `scripts/lib/ship-batch.ts`).
  The ship bot merges `main` plus up to 4 landable PRs, oldest first (a migration alone, when it is
  the oldest; ADEV-1605), onto a `ship-batch/…` branch and starts
  `predeploy.yml` (standard) and `e2e-tests.yml` on it. Green: it lands exactly those heads, each only
  while `main` is still the tree that was tested, and deploys once. Red, after one rerun for flakes:
  it tests the shorter combinations side by side, lands the longest green one, and sends back only the
  PR that broke the next. If `main` is red by itself, nobody is sent back and the list chat says so.
  A lone PR that already contains `main` skips this, because its own checks ran on that tree. Not
  covered: a PR that changes `.github/workflows/` lands alone, because the job's token may not push
  one; and `fixall:land-reviewed` lands the PR it names at once, which is also the way out if the
  batch check itself breaks. Never delete or push a `ship-batch/` branch by hand.
- **Deterministic shipping is separately opt-in.** `agent-ship.yml` runs
  `land-and-deploy.ts` with one tested batch per tick. It does not run a
  harness or hold production secrets; the production workflow retains its own
  merged-source quality and migration gates. Drafts/held handoffs stay held,
  cloud eligibility is revalidated against Astrid, merge commits preserve
  `AWAITING-DEPLOY` ancestry, and the merge is pinned to its inspected head.
  A destructive pending migration still stops shipping; additive ones ship (AWTD-1680). A commit with an in-flight/successful
  deploy is not dispatched again; two failed attempts require human investigation.
  An agent PR that conflicts with `main` or whose checks finished red is not held forever: its
  task goes back to Ready, still assigned, with a comment naming the branch to resume from
  (ADEV-200, FIXALL_WORKFLOW.md → *Doing must not be a dead end*).
  It runs on its schedule and whenever an agent PR's CI finishes, and only while
  `ASTRID_SHIP_ENABLED=true` (set 2026-10-31).
  What it holds for review (a `.github/` change, a hand-opened PR) is not a dead end either. The
  **landing sweep** at the start of every `/fixall` run on Jon's Mac reads and lands those PRs:
  `npm run fixall:held`, then `fixall:pr-review` and `fixall:land-reviewed` (ADEV-325,
  FIXALL_WORKFLOW.md → *Doing must not be a dead end*).

- **DEPLOY WHAT YOU FINISH, once the gates are green.** Jon, 2026-10-13: *"Interactive
  sessions and automatic can deploy with clean tests and monitor to make sure it works.
  Don't block on me."* So a green run ends in production, not in a report offering to ship.

  > This bullet said **"NEVER DEPLOY. Not once, not 'just this one'"** until 2026-10-13, and
  > that was right while nobody had said otherwise — an agent once shipped five migrations by
  > getting it wrong. It is kept here because the *reason* still holds: the ban was never
  > about deploying, it was about deploying something unverified.

  A production deploy is a `workflow_dispatch` of
  `.github/workflows/production-deployment.yml` — nothing auto-deploys, and pushing still
  ships nothing. Dispatch it yourself when, and only when:

  ```bash
  npm run predeploy                                    # 16/16 on the MERGED main
  git diff origin/prod origin/main -- prisma/migrations/   # additive only, or ask Jon
  gh workflow run production-deployment.yml --ref main \
    -f skip_tests=false -f allow_destructive_migrations=false
  gh run watch <run-id> --exit-status                  # to completion, not an early green step
  scripts/verify-deployed-sha.sh "$(git rev-parse origin/main)"
  ```

  **Gate the MERGED `main`, not just the branch.** On 2026-10-13 all seven of a run's PRs
  were green individually and the gate on the merge still went red.

  **Two things are still not yours to decide.** A **destructive or data-rewriting migration**
  (`DROP`, `RENAME`, `SET NOT NULL`, `UPDATE`, `DELETE`, `TRUNCATE`) applies during the deploy, in a job
  that runs *before* the new code is live — four dropped columns took production down on
  2026-09-18 and a redeploy could not undo it. So that kind of migration goes to Jon, and
  `allow_destructive_migrations` stays `false`, which makes the workflow refuse rather than
  guess. **Additive migrations ship like any other change** (Jon, 2026-11-15; FIXALL_WORKFLOW.md
  → *Autonomy*). And a **red gate** is red: if you believe it is a false
  alarm, prove it on the record first (a stale `.next/types` artifact did exactly this on
  2026-10-13 — see [AWTD-1245](https://astrid.cc/t/AWTD-1245)).

  A run that cannot dispatch (a scheduled `claude -p` session, where `gh` is denied, or
  an ephemeral agent run, which has no `actions: write`) does not deploy: it leaves the
  task **in Doing** with `AWAITING-DEPLOY: <sha>`, and the **runner** or the ship workflow
  deploys after the run and completes it, the same arrangement that opens the PRs
  (`scripts/land-and-deploy.ts`, docs/FIXALL_WORKFLOW.md → *Deploying is part of finishing*).
- **Pushing is NOT deploying, and needs no permission.** This bullet said the opposite for a
  long time — "`git push origin main` is a production deploy" — and the claim was wrong every
  time it was written (AWTD-879, the fifth). Since #204 that workflow has one trigger,
  `workflow_dispatch`, so a push to `main` ships nothing. Push finished work at the END of a
  run, once, so Jon can review it without having to ask (CLAUDE.md rule 3;
  docs/FIXALL_WORKFLOW.md → *Pushing is part of finishing*). Establish the fact by reading
  the workflow file and `gh run list --workflow=production-deployment.yml`, never the Vercel
  deployment list — an Actions deploy appears there as `source=cli` and reads as a human. The
  ratchet is `tests/rules/pushing-main-does-not-deploy.test.ts`.
- **A task is finished when production serves it** (Jon, 2026-10-13: *"Don't move to done until
  deployed to prod"*). Committed, gates green, PR merged, deployed, and
  `scripts/verify-deployed-sha.sh` agrees — *then* say in the report what production is
  serving. **Do not mark it complete**: it waits in Testing and a person moves it to Done
  (Jon, 2026-12-10, ADEV-783; FIXALL_WORKFLOW.md → *Work on `main` moves to Testing*). The old finish line stopped at "committed with predeploy
  green", which is how [AWTD-839](https://astrid.cc/t/AWTD-839) sat committed-but-unpushed
  for seventeen days and [AWTD-1039](https://astrid.cc/t/AWTD-1039) sat PR-less for four,
  both while the board said done. A task whose deploy is gated on a migration stays
  **incomplete**, with the reason on it — do not mark it done and mention the gate in
  passing.
- **Claim each task atomically before working it**, with this harness's own mailbox:
  `npx tsx scripts/claim-fixall-task.ts <taskId> ready --agent <claude|copilot|codex> --list <board-id>`. Exit 2
  (`CLAIM_CONFLICT`) means a peer session took it first — move to the next task silently.
  This matters most for unassigned tasks: every loop polling the board sees them, and the
  claim is what makes exactly one of them the owner.
  Omitting `--agent` assigns the task to Copilot.
- **One isolated branch/worktree per task, and one `/fixall` session per working tree.**
  In a Copilot app session, use the branch and worktree the session already created; do not
  run raw branch-creation commands inside it. Other harnesses should reuse an already-isolated
  task branch or create one with their native session/worktree workflow.

  This is enforced, not merely advised: `scripts/fixall-session.ts` refuses to start a second
  run in a checkout another live session holds. On 2026-09-09 two Claude Code sessions ran
  here at once — one created a branch, moving `HEAD` while the other had six files
  uncommitted, and both wrote the same fix for AWTD-865. **Never run `git checkout` or
  `git checkout -b` in a tree you did not lock.**
- **Remove branches once merged** (Jon, 2026-11-12). Both GitHub repos have
  `delete_branch_on_merge` on, so merging a PR deletes its remote branch; then
  `npm run work:done <slug>` removes the worktree and deletes the local branch (and the
  remote one if it survived). It asks only when the branch is not merged into `origin/main`.
  An orchestrator merging several PRs cleans every merged task worktree at the end of the run.
  Then it sweeps GitHub: `npm run branches:prune` (and `-- --repo ../astrid-core` when core
  PRs merged) deletes remote branches already merged into `main`. It keeps `main`, `prod`,
  open-PR heads, and merged-looking branches younger than 7 days with no merged PR (a peer's
  fresh branch). `--dry-run` lists without deleting. No need to ask (Jon, 2026-11-13).
- **Gates:** on a cloud runner, run only a fast subset before pushing: `npm run typecheck`,
  `npm run lint`, and the tests for the areas you touched. PR CI is the full gate and production
  `quality-gates` is the last line (ADEV-379). Locally, run `npm run predeploy`; it already runs
  `npm run check:reuse` and `npm run check:design` (the design ratchet: no count rises; lower a budget when
  your change lowers its count).
- **UI changes run the bundle check and fix the e2e specs (ADEV-918).** When the diff touches
  `components/` or `app/`, run `npm run build:next && npm run check:bundle` before pushing, and
  grep `e2e/` for the selectors, testids and copy the change removes or renames; update those specs
  in the same PR. Three PRs went red on `authenticated-critical` after handoff (#1363, #1364, #1368).
- **A red predeploy files its own Astrid task.** If it was your own mid-refactor breakage,
  close that task with a one-line explanation rather than leaving a false alarm on the board.
- **If a task is blocked by something outside the repo**, say what unblocks it
  (docs/FIXALL_WORKFLOW.md → *Waiting carries its condition*): a high-risk decision or a credential
  only Jon has → hand it back (`assign-task.ts <id> jonparis@gmail.com --handback`, Inbox, with the
  question; a low-risk choice you decide and record, FIXALL_WORKFLOW.md → *Autonomy*);
  blocked on another task → `set-task-status.ts <id> Waiting --blocked-by <id>`; blocked on an
  external event → explain it in a comment and `set-task-status.ts <id> Waiting --until <recheck
  date>`. Do not close it, and do not work around the block by breaking users.
- **If every Ready task is blocked, say so in a few lines and stop.** A run that ends with
  "nothing actionable" is a correct run. Do not invent busywork to fill it. The one exception is
  the **standing work list** (ADEV-638, Jon 2026-12-06): when home, spill and the attention inbox
  are all empty, `get_agent_queue { standing: true }` (`claim-next-fixall-task.ts --standing`,
  `astrid-agent queue --standing`) offers one item from `ASTRID_STANDING_LIST_ID`. Only an item the
  list's owner created counts, at most `ASTRID_STANDING_DAILY_CAP` (default 3) per agent per 24h,
  one per poll. It carries `board.home: false` and `standing` in the answer, is claimed atomically
  like any task, and ends in a PR like any other. Scope: test coverage, performance, flaky-test
  hunts, ratchet budgets, agent productivity, security review, competitive analysis. Never invent
  an item yourself. A real issue you
  *found* while working is different: file it straight to Ready (FIXALL_WORKFLOW.md →
  *Autonomy*) and, if there is time, take it.

## For UI tasks: look at it

"The layout is broken" cannot be diagnosed from markup. The Chrome extension is often not
connected, so use Playwright against a dev server instead: render the component in a throwaway
route under `app/[locale]/`, screenshot it, and **measure the DOM** rather than trusting your
eye. Delete the scaffolding afterwards and confirm `git status` is clean.

**A task that changes anything a person sees attaches screenshots to the task before handoff
(ADEV-983).** Predeploy and CI run no browser, so "passed predeploy" says nothing about how it looks.

```bash
npm run build:next && npm run playwright:setup:ci-auth
npm run ui:shots -- /lists/<id> /projects/<id> --task ADEV-123 --caption "after"
```

`ui:shots` signs in against a local production build, shoots each route at phone (390), iPad
(1024) and desktop (1440) with the sidebar open and collapsed, and attaches the PNGs with
`scripts/upload-task-attachment.ts`. `--sidebar open|collapsed|both`, `--widths phone,ipad,desktop`
and `--out <dir>` narrow it; without `--task` the files stay in `.agent-output/ui-shots`.

- One shot per surface the pattern appears on (the table in `docs/specs/SHARED_PATTERNS.md` §4b),
  not the one the task names. A replacement of call sites attaches **before** (run it on `main`) and
  **after**. A fix to a fix re-shoots the original report's screenshot, not only the new symptom.
- The handoff says which surfaces were looked at and which were not.
- **Review holds a visible change whose task has no screenshots** (FIXALL_WORKFLOW.md → *Fix the
  pattern, not the place* → *Looking, choosing and testing*).

**Inputs meet a real keyboard before handoff (ADEV-984).** A change to an input, a composer, a
scroller with snap points, the viewport meta or a fixed footer runs `npm run keyboard:check` in
astrid-ios, on a Mac, before it is handed off. It loads the web app (production by default;
`-- --url <preview>` for a preview deploy) in the iOS app's Debug-only WKWebView on an iPad and an
iPhone simulator, signed in as a minted per-run account. For each input (list quick add, board
column add bar, comment composer, message composer, task title in details) it taps the field,
waits for the software keyboard and types. It checks that the field stays inside the page's visual
viewport, that the same list or column still shows, and that the text arrived. Screenshots land in
the result bundles, and the run ends with one `RESULT:` line naming any input that failed. Desktop
browsers and Playwright device emulation have no software keyboard, so they cannot stand in for
it. A cloud runner has no simulator, so it writes `NEEDS-MAC: keyboard:check` in its handoff
instead of skipping the check silently.

**On a Mac, look at it beside the app too (ADEV-1018).** From an astrid-ios checkout,
`npm run parity:check -- --screens list,board --url <preview or local server>` captures the same
screen in the iPhone, iPad and Mac apps and on web, and writes app | web | difference pictures with
a match score. Any difference `summary.md` does not list as agreed is a finding: fix it or name it
in the handoff. A cloud run has no Mac, so it says the apps were not compared. The Mac loop runs the
full set against production every night, and files a task titled "The app or web changed on
<screen>: fewer pixels match" when a score falls. That says something changed, not which side or
whether it is worse. If your change was meant to move web, say so on its task.

Two traps worth knowing: a folder starting with `_` is a Next private folder and will 404, and
swapping files under a running dev server corrupts its HMR state — restart it rather than
debugging the 500.

A 500 on **every** route, with `application-code` at ~1ms and a `SyntaxError: Unexpected
non-whitespace character after JSON` naming no file, is a corrupt `.next` manifest, not your
component — `npm run dev` repairs it via its `predev` guard, and
[docs/fixes/DEV_SERVER_500_CORRUPT_NEXT_CACHE.md](./fixes/DEV_SERVER_500_CORRUPT_NEXT_CACHE.md)
explains why it reads as unrelated to the cache (AWTD-934).

## Environment gotchas

- `GET /api/v1/tasks/[id]` returns `{ task, meta }` — `body.lists` is undefined, and a script
  that assumes otherwise will compute an empty list and strip every membership.
- The repo's scripts load `.env.local` via dotenvx. A plain `import 'dotenv/config'` reads
  `.env` instead and silently yields undefined ids.
- `vercel` may not be on PATH, so `monitor:vercel` and `deploy-preview.sh` can fail. That does
  not block local work; note it rather than fighting it.
- `next-env.d.ts` is generated and flips between `./.next/types/…` and `./.next/dev/types/…`
  depending on whether `next dev` or `next build` ran last, so it shows up modified after any
  dev session. Revert it; do not commit the flip.
- **This file must exist on the branch you are working.** The web half of `/fixall` once lived
  only on an unmerged feature branch, so it vanished on every checkout and the loop ran on
  whatever happened to be loaded in memory. If `/fixall` behaves unlike this document, check
  `git ls-files docs/FIXALL_WEB.md .claude/commands/` first.

See [ASTRID.md](../ASTRID.md) for architecture, [docs/CLI_OPERATIONS.md](./CLI_OPERATIONS.md)
for deploy rules, and `/fixstuff` for the interactive, pick-one-task-at-a-time version.
