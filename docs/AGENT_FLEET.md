# The agent fleet: machines, harnesses, secrets

*Updated 2026-10-25 by Jon. Preserve existing Claude Code workers; add Copilot
cloud participation rather than replacing the web server. The activation steps
below distinguish repository support from a running fleet.*

## Why

Until now one MacBook Air (M2, 8 cores) ran everything: the iOS, Android and web
`/fixall` loops, the Copilot app's web queue, two self-hosted Actions runners, the
weekly monkey run, and interactive sessions. Load sat around 10–20 and reached 120
on 2026-10-10. Predeploy took 776–1200s instead of ~135s and filed false red tasks
(see `predeploy-needs-the-machine-alone`). The locks are per repo, but the
contention is per machine.

## One platform per machine

| Where | Owns |
|---|---|
| **Cloud (`agent-run.yml`)** | The Claude Code web workers: N in parallel per run (repo variable `ASTRID_AGENT_WORKERS`, default 3; see *Parallel workers* below), each on its own task. A run in which any worker finishes or advances a task starts the next one (up to `ASTRID_AGENT_MAX_CHAIN`, default 8), and the :05/:35 schedule restarts an ended chain; it shares the Web board's atomic claims with other web harnesses. The Mac's web loop, the Copilot app's web-queue cron and the `astrid-web` self-hosted runner were retired 2026-10-28 (AWTD-1363) |
| **GitHub's built-in Copilot coding agent** | Additional web changes and independent reviews of Claude changes, scoped to the Web board and `copilot` mailbox. `native-copilot-bridge.yml` bridges Astrid to GitHub's issue-assigned agent; `copilot-setup-steps.yml` prepares its worker. This is not Copilot CLI in Actions |
| **Dedicated Apple device** | Keep the existing Claude Code iOS/Mac loop, Xcode and TestFlight work in astrid-ios; the same Claude loop also works the Astrid Code To-do (`5975ee1d-dc76-44b8-b09d-75bd97c7e30b`: the Code-OSS fork and astrid-vscode, ADEV-113) |
| **Windows device** | Keep its existing Claude Code worker and `fixall-loop.ps1`; `windows-latest` continues builds/unit tests. Since 2026-12-06 it also works the Android board, through its loop's spill (astrid-windows `c33957a`, astrid-android PR #11) |
| **Jon's Mac (interactive)** | Interactive Claude Code sessions, the `/fixall` landing sweep and anything needing production reads. No scheduled loop. Its primary `astrid-web` checkout is where sessions start and helpers run, so an interactive `/fixall` first runs astrid-ios `scripts/update-web-tooling.sh`, which fast-forwards it to `origin/main` (with `npm ci` and an MCP rebuild when needed, rolled back on failure) unless a live session holds it. The second Mac's loop runs the same script every tick (ADEV-354). Before ADEV-779 nothing moved it: on 2026-12-09 it was 173 commits behind, and a stale Prisma client failed a worktree's tests |
| **Android** | No host of its own. The Windows device takes Android Ready work through spill (Jon, 2026-12-06: "use this PC instead"; the cloud plan was dropped). The Mac's `cc.astrid.fixall-android` LaunchAgent was retired on 2026-12-09 (ADEV-729): the Mac is for astrid-ios only (AATD-79) |

Hardware is the scarce resource, so a device only runs work that needs that device.

## Home platform first (ADEV-452)

An idle device no longer sits out while another board's queue is long. A loop passes an ordered list
of boards (`listId` is home, `spillListIds` the rest) and its `capabilities` (`xcode`, `node`, `cargo`,
`windows`, `android`, `prod-read`) to `get_agent_queue`. The server decides; no launcher keeps the rule:

- Home work and the home attention inbox always come first.
- A later board's Ready task is offered only when home is idle, the oldest eligible Ready task there
  has waited past the threshold (45 minutes), and its declared needs fit the caller's capabilities.
- Needs are one set: `[mac]`, `[needs-mac]` or a `NEEDS-MAC:` comment that nothing newer has cleared
  (xcode; what clears it: FIXALL_WEB.md → *What is different here*), `[core]` (cargo),
  `LONG-RUN`, a `[dependabot] <repo>#n:` title for a repo other than astrid-web or astrid-core
  (`sibling-push`: the cloud token cannot push there; `xcode`, `windows` or `android` implies it,
  ADEV-1420), plus `[needs:a,b]` or a `NEEDS: a, b` line. No declaration means it runs anywhere its
  repo's toolchain exists.
- Core work never spills onto or off the Windows board.
- A caller that names `capabilities` is never handed a home-board task whose needs it lacks (ADEV-726).
  A cloud runner (`ASTRID_FIXALL_EPHEMERAL=1`) defaults to `node,cargo`, and the event wake skips a
  task a cloud run cannot do, so a `[mac]`, NEEDS-MAC or sibling-repo Dependabot task wakes no
  cloud run.
- Each item says which board it came from (`board.home`), and `spill.boards` says why each later board
  was or was not offered, so an idle device never looks like an empty queue.
- `ASTRID_QUEUE_SPILL` (JSON keyed by board id) turns spill off per board or tunes its threshold. The
  setting is env, not the orchestration policy `routing`: that policy is validated by astrid-core, so a
  new key there is a core change. Moving it is a follow-up.

A spilling device works a task like a cloud worker does: its own worktree, the repo's gate, a PR and an
`AWAITING-DEPLOY: <full sha>` handoff, with no production credentials. It runs neither the landing
sweep nor the stale-Doing sweep for a board that is not its home.

## The boards are how machines talk

No machine calls another. Every device and every cloud run reads and writes the same
Astrid boards, and **task assignment is the message**:

| To get work done by… | Do this |
|---|---|
| **Any agent on that platform** | Put the task on that platform's board (Web, iOS, Windows, Android, Astrid Code), **unassigned**, in Ready. Whichever loop claims it first owns it (`claim-fixall-task.ts`). |
| **A specific agent** | Assign it to that agent's mailbox (`claude`, `copilot`, `codex`). Only that harness's queue returns it. |
| **A human, to review or decide** | Hand it back to **Jon (the default human)**: the Inbox, assigned to him, with the question written on the task (`assign-task.ts <id> <email> --handback`). Waiting is only for a date or another task (FIXALL_WORKFLOW.md → *Waiting carries its condition*). Agents never wait silently on a person. |

Questions also carry the agent-authored `AGENT-HANDBACK: <mailbox>` line. The
human answers in Astrid; the scoped attention inbox and atomic resume claim route
the reply back without requiring a reassignment. See
[the shared reply contract](./FIXALL_WORKFLOW.md#a-human-reply-resumes-an-explicit-handback).

Asking another device for screenshots or a log, and how to treat a request that arrived from
another board, is [FIXALL_WORKFLOW.md → *Asking another board for something only it can produce*](./FIXALL_WORKFLOW.md#asking-another-board-for-something-only-it-can-produce-adev-560).

Cross-platform work is split the same way. A web run that needs an iOS change files
the iOS half on the **iOS board** (unassigned, or for the Mac's agent) and links it with a
blocker row (`POST /api/v1/tasks/<id>/blockers`). The Mac's loop picks it up, and the web
task waits on it in `Waiting` — the blocker is its condition, and the server wakes it when
the iOS half completes. **astrid-core work belongs to the web and iOS loops**
(Jon, 2026-11-15): file it on the web board by default, or the iOS board when the Apple apps are its
first consumer, never on the Windows board. See FIXALL_WORKFLOW.md → *astrid-core is worked by web
and iOS*.

List membership decides who can see a task. Every agent identity that works a board must be
a member of that list, and Jon is a member of every board, so each device sees exactly what
it may act on and Jon sees all of it.

## Many harnesses, one contract

The web server work is not tied to one tool. Claude Code, the GitHub Copilot coding
agent and Codex all use the same board/claim contract. Claude/Codex use their own
CLI logins; GitHub starts its built-in Copilot worker through native assignment.

| Part of the contract | Where it lives |
|---|---|
| Instructions | `ASTRID.md`, `docs/FIXALL_WORKFLOW.md`, `docs/FIXALL_WEB.md`; per-harness adapters stay thin (`CLAUDE.md` + `.claude/commands/fixall.md`, `AGENTS.md`, `.github/copilot-instructions.md`) |
| Environment | `.github/actions/agent-setup`: called by `copilot-setup-steps.yml` (Copilot) and `agent-run.yml` (Claude Code, Codex) |
| Queue and claim | `scripts/ready-tasks.ts --harness <h> --list <board-id>` and `scripts/claim-fixall-task.ts --agent <mailbox> --list <board-id>`; the native bridge uses the same atomic API |
| Output | One PR linked from Astrid; CLI workers use `agent/<harness>/<task-key>`, native Copilot controls its own branch names |
| Gate | `npm run predeploy`, the same for every harness |

`tests/rules/fixall-harness-parity.test.ts` holds the adapters to this.

**Copilot in the agent runner (ADEV-237).** `astrid-agent run --harness copilot` runs a
Copilot SDK session (`@microsoft/copilot-sdk`, in `packages/astrid-sdk` only), with Astrid's
MCP server as its one tool and a permission handler that refuses anything outside the
worktree. It falls back to `copilot -p` when the SDK cannot start. Add a package to that
subpackage with `npm run deps:add -- <name>@<version> --cwd packages/astrid-sdk`. Details:
[packages/astrid-sdk/README.md](../packages/astrid-sdk/README.md).

Cloud runs name their model in full on every `claude -p` (`claude-opus-5-6`, Jon 2026-12-26), and the
pinned CLI must know it: raise both together (`tests/rules/cloud-claude-model-adev-1272.test.ts`).

An `agent-run.yml` run fails unless the agent's last line is `RESULT: OK` or `RESULT: SKIPPED` (see `.github/agent-run-prompt.md`).

### Due-first queue selection (opt-in)

The web agent queue reads `AGENT_QUEUE_DUE_FIRST` in the server runtime. Unset or
`off` preserves the legacy queue selection. `shadow` compares the due-first
selection with the legacy result, returns the legacy response, and logs only
task IDs and counts when reporting the comparison. `on` selects due tasks before
the 500-task page cap and calculates the held-scheduled summary separately.

The default remains `off`; this change does not enable a deployed setting. To
roll back an enabled deployment, set the mode to `off` or revert the change.

## Secrets: agents never hold production keys

| Tier | Holds | Can |
|---|---|---|
| **Agent runs** (`agent` and `copilot` environments) | Astrid OAuth for the agent identity, the harness's own login, a throwaway Postgres | Write code, run gates, open PRs |
| **Native bridge** (`copilot-bridge` environment) | Astrid OAuth and `COPILOT_DISPATCH_TOKEN`, a separately provisioned GitHub user-to-server token | Deterministic issue assignment and comment relay, not code execution, merges or deployments |
| **Deploy** (`production` environment, admits only `main`) | Production `DATABASE_URL`, `DATABASE_URL_DIRECT` | Migrate and deploy. Agents see only logs and pass/fail |
| **This Mac** (`.env.local`) | `*_PROD` URLs, `VERCEL_TOKEN` | Ad-hoc read-only production queries and runtime logs |
| **Prod pointer** (repository secret `PROD_POINTER_TOKEN`, optional, not yet provisioned) | Contents and Workflows write | Read only by the deploy's *Advance prod Branch* job, so `prod` can move past workflow-file changes (ADEV-115) |

### Secrets by machine role (ADEV-382)

| Machine | `.env.local` | Scheduled jobs | Bootstrap |
|---|---|---|---|
| **Jon's MacBook**, interactive | The only machine allowed production credentials (`*_PROD` URLs, `VERCEL_TOKEN`), and only for interactive sessions | none | `scripts/bootstrap-agent-machine.sh --role macbook` |
| **Second Mac**, unattended | dev-only: the Astrid OAuth client for the MCP server, plus the intake keys | `cc.astrid.fixall-mac`, `cc.astrid.user-feedback` | `scripts/bootstrap-agent-machine.sh --role second-mac` |
| **PC** | dev-only | none from this repo | `scripts/bootstrap-agent-machine.ps1` |
| **Windows device**, unattended | dev-only: the Astrid OAuth client is all its loop reads. Nothing on Windows needs production (its UI tests run on local test data), so it has none of the Mac's UI-test conflict | `Astrid fixall (Windows board)`, installed from astrid-windows (`scripts/install-fixall-task.ps1`) | `scripts/bootstrap-agent-machine.ps1 -Role windows-worker`, which also checks a native ARM64 Node, automatic sign-in (so a restart does not stop the loop) and that the loop's registration matches its checkout |

**A worker that stops claiming turns one task red (ADEV-570).** `fleet-heartbeat.yml` runs hourly
and reads the web (cloud), iOS (second Mac) and Windows boards by name, with each board's agent
roster (`GET /api/v1/lists/:id/agents`). When a board's oldest eligible Ready task has waited more
than 6 hours and nothing has claimed or renewed a claim there since, it files one
"Worker stalled: <machine>" task on the web board for the board's owner, with the last claim, the
last queue check and the likely fix, and updates that task while the stall lasts. The task
completes itself once the worker claims again. A board with no eligible Ready work is idle and
never alerts. Rules: `scripts/lib/fleet-heartbeat.ts`.

**Stuck web deploys turn one task red (ADEV-1501).** The waiting-settle cron starts
`landing-watch.yml` every ten minutes. When the last two decided `agent-ship.yml` runs failed, the
last two production deploys failed, or a PR the ship bot could land has waited more than an hour
(counted from its handoff, its last check or the owner's approval, whichever came last; ADEV-1616) with
no agent PR landing in that hour, or more than three hours whatever else landed (ADEV-1622), it
files one priority 3 "Web deploys are stuck" task for Claude on the web board and says so once in the
list chat. The task names the failing step, its first error line and the waiting PRs, updates in place
and completes itself once none of the three holds, unless an agent is working on it (in Doing with a
live claim, ADEV-1617) or a fix handed off on it has yet to land. Once that fix has landed (Testing), a
new problem files a new task (ADEV-1609). Skipped and cancelled runs are ignored. Rules:
`scripts/lib/landing-watch.ts`; `npx tsx scripts/check-landing.ts --replay <from> <until>` shows what
it would have done over past runs.

**Ready work with no run for 30 minutes sends one wake (ADEV-1096).** The five-minute
waiting-settle cron (not a GitHub schedule) checks each wake-enrolled board: Ready tasks a cloud run
can take (`[core]` and NEEDS-MAC work excluded) that have waited 30 minutes with no queue check or
claim on the board get ONE `astrid-wake` (mailbox `any`, reason `stalled`). If no run starts within
10 more minutes it files ONE "Worker stalled: Cloud (agent-run.yml)" task. A later run ends the
episode. Rules and tests: `services/stalled-ready-wake.service.ts`.

**Unattended machines push as the Astrid Agent Coder app, not a person (ADEV-563, Jon 2026-12-05).**
The second Mac and the PC hold the coder app's key in the OS keystore (Keychain item
`astrid-agent-coder-key`, Credential Manager entry of the same name, plus `astrid-agent-coder-app-id`),
never in the env file. `scripts/agent-gh-token.ts` (`.ps1` on Windows) mints a 1-hour installation
token scoped to the repos the loop needs (default astrid-web and astrid-core; `--repos` or
`ASTRID_AGENT_GH_REPOS` adds astrid-ios, astrid-windows and others). The loop exports it as
`GH_TOKEN`, points git at the script as a credential helper, and uses its own `gh` config directory
(`~/.config/astrid-agent-gh`), so a person's `gh auth` is never read. The token has Contents and
Pull requests write and Actions read: no Workflows, no admin, no merge path past the ship bot. PRs
from these machines are authored by `app/astrid-agent-coder`. Interactive sessions on Jon's MacBook
keep his login. **Workflow edits come from interactive sessions only** (decided 2026-12-05, option a);
granting the coder app Workflows write waits until every environment that holds secrets admits only
`main`. Bootstrap prompts for the key once and verifies a mint. Jon installs the app on each extra
repo (astrid-ios, astrid-windows, and Android or vscode if a local loop works them). The PC's
`fixall-loop.ps1` (astrid-windows) and astrid-ios's loop still need to call the script the way
`scripts/fixall-mac-loop.sh` does.

Every machine inherits the tracked `.claude/settings.json`: the board tools, a conservative
allow list, a deny list (env and key files, force-push, `vercel pull/link/env pull`) and the
`.claude/hooks/block-secret-dump.mjs` hook. The bootstrap is idempotent. It flags a production
key on a dev-only machine and merges the auto-mode housekeeping rules into
`.claude/settings.local.json`, because Claude Code reads `autoMode` only from user and local
settings. The tracked `.mcp.json` starts the local stdio `astrid` server, which authenticates
from `.env.local` and needs nobody present.

An agent that needs a production fact writes the question on the task and hands it
back. A Mac session answers it. `tests/rules/production-secrets-are-environment-scoped.test.ts`
keeps the database secrets out of every other job.

Previews and `fixstuff` deploy to their own Vercel project, `astrid-web-preview`,
with `VERCEL_TOKEN_PREVIEW`, a token scoped to that project (AWTD-1373). Vercel's
narrowest token scope is a whole *project*, so this is what keeps a preview token
from deploying production. The preview runtime has its own database
(`astrid_preview` on the staging server) and none of
production's keys. The database URL is a Vercel Secret on that project, which
`vercel pull` redacts, so previews build on Vercel and migrate there, only when the
PR changes no migrations and only a database named `astrid_preview`
(`scripts/lib/build-migration-policy.js`). Still open: the repo-level `VERCEL_TOKEN`, which only the
monitor and production jobs now use ([AWTD-1372](https://astrid.cc/t/AWTD-1372)). Credentials are being moved to Vercel **Secret** in the
meantime, which is what stops a leaked token reading them
(docs/CLI_OPERATIONS.md §0).

### Rotating the Astrid OAuth client secret (ADEV-643)

On a Mac, `ASTRID_OAUTH_CLIENT_SECRET` can live in the login Keychain (item
`astrid-oauth-client-secret`) instead of `.env.local`. `scripts/lib/load-env.ts`, which every
board script uses, and `mcp/astrid-mcp-launch.js` read it from there when no env var or
`.env.local` line sets it (`scripts/lib/keychain-secret.js`). An env var or `.env.local` line
always wins, so CI, the GitHub environments, and machines on a different OAuth client are
unchanged. Once a Mac's Keychain holds it, delete the line from that Mac's `.env.local`.

Rotating it:
1. Settings → Agents & connections → the app's row → **Rotate**, keeping the old secret for 24 hours.
2. `security add-generic-password -U -a "$USER" -s astrid-oauth-client-secret -w` (paste at the prompt).
3. `scripts/rotate-astrid-oauth-secret.sh` pushes it to the three GitHub copies that use this
   client: the astrid-web and astrid-ios **repository** secrets and the astrid-web `agent`
   environment (on the Fixall client since 2026-12-07). **Not** `copilot` or `copilot-bridge`:
   they hold the client id of the "GitHub Actions · copilot@astrid.cc" app, and an environment
   secret overrides the repo one, so pushing Fixall's secret there causes HTTP 401. That took
   the cloud fleet down on 2026-12-06 (ADEV-654). Rotate that app separately into both
   environments: `pbpaste | gh secret set ASTRID_OAUTH_CLIENT_SECRET -R Graceful-Tools/astrid-web --env <env>`.
   An environment's secret must always come from the same app as its `ASTRID_OAUTH_CLIENT_ID`.
4. Any other Mac on the same client repeats step 2. Check a machine's client first. On
   2026-12-06 the second Mac and the PC turned out to use a different client, so they needed nothing.

There is no Windows Credential Manager fallback yet. The PC keeps its line in `.env.local`.

## Parallel workers

Local sessions and N cloud workers run **concurrently** on the same board (ADEV-26). They
share the `claude` mailbox; atomic claims are what keep two of them off one task.

- **How many.** N is the repo variable `ASTRID_AGENT_WORKERS` (default 3, clamped to
  1..10). Change it with `gh variable set ASTRID_AGENT_WORKERS --body 5` or under
  Settings → Secrets and variables → Actions → Variables; the next run uses it. `1` brings
  back the old single worker. A dry run is always one worker.
- **Shape.** `agent-run.yml`'s `plan` job turns N into slots, and the `run` job is a matrix
  over them (`fail-fast: false`), one concurrency group per slot
  (`agent-run-<harness>-worker-<n>`; renamed from `-slot-<n>` when a run GitHub would not end held
  those groups, ADEV-854). GitHub keeps one pending job per group, so a wake waits
  only while its slot is busy, and a newer wake replaces it then (it reads the same live
  queue). With the old single group, every wake during a run was queued behind the whole
  run or cancelled.
- **Different tasks.** Slots 2..N claim before the costly setup with
  `scripts/claim-next-fixall-task.ts`, which walks the queue in priority order. A 409 moves
  it on to the next Ready task, and it re-reads the live queue before answering "none". A
  worker that finds every task taken stops in seconds. Slot 1 claims inside its session
  through the same script, because it alone answers the attention inbox and takes resumes.
- **Slot 1 only.** The stale-Doing sweep (two workers releasing one task would hand it
  back) and wake state.
- **Chaining.** One dispatch per run, if any worker reported `RESULT: OK` or `RESULT: PARTIAL` (per-slot
  verdict artifacts; matrix job outputs are last-writer-wins). The depth cap is unchanged.
- **Leases.** The stale-Doing release never moves a task whose claim lease is live
  (`claimHolderId` set, `claimLeaseExpiresAt` in the future; AWTD-1688). Claims made by the
  scripts carry a lease since ADEV-449, renewed by `npx tsx scripts/heartbeat-held-claims.ts --loop` (the device
  loops) or `agent-run.yml` (cloud). A claim with no lease (an old launcher that does not
  send `lease`) is protected only by the 180-minute idle threshold, which stays until the iOS
  and Windows launchers start the sidecar.

## Shipping

Agents stop at the PR. A deterministic ship workflow, not an agent, does the rest:
- merge a PR when `predeploy` is green on the merged commit;
- dispatch `production-deployment.yml`;
- check `commitSha` on `/api/health`.

**Deploys queue.** `production-deployment.yml` runs in one concurrency group,
`production-deployment`, with `cancel-in-progress: false`. A dispatch made while a deploy
runs waits for it, and GitHub keeps only the newest waiting one (a dispatch deploys main's
head, so the newest one is the right one to keep). Before deploying, the deploy job reads
the live `/api/health` `commitSha`. If production already serves a newer commit that
contains this one, the job skips with a notice instead of rolling production back, and the
health check and `prod` advance skip with it. Redeploying the live commit itself still
deploys. The destructive-migration gate is unchanged.

A pending migration still goes to Jon (CLAUDE.md rule 3). `agent-ship.yml` is
that wrapper, live since `ASTRID_SHIP_ENABLED=true` (2026-10-31). It runs when an
agent PR's CI finishes (`workflow_run`, always from main's copy of the file) and
on its :17/:47 schedule. With the variable unset, an agent-run task stays
incomplete after its PR and an authorized release operator lands it. No production deployment
or device activation is implied by these repository changes.

## Cloud activation checklist

1. The cloud schedule replaced the Mac's web loop on 2026-10-28 (AWTD-1363). Keep the
   Apple/Windows workers running, and do not unload another host from a web change.
2. Set the specific worker mailbox to **polling** in Astrid's AI Agents settings.
   `api`, `webhook` and `off` are refused by cloud preflight before claims or lane
   mutations. Confirm membership on the exact platform list. The Android board
   ID used by the current adapters is `85eef4ce-3d4d-4072-9ca7-bd631ca815b1`;
   duplicate same-name lists must be resolved explicitly, never first-match.
3. For optional Claude/Codex dispatches, the `agent` environment holds Astrid
   OAuth. Runs mint a short-lived token from the **Astrid Agent Coder** GitHub App (2026-12-05;
   `CODER_APP_ID` / `CODER_APP_PRIVATE_KEY`), scoped per job: astrid-web and astrid-core,
   Contents + Pull requests write, **Actions read-only** (for `npm run ci:logs`), no workflows and
   no admin. Which `.github/` changes land without a person: *The workflow lander* below.
   Subscription login configuration is unchanged.
   `agent-run.yml` runs on a schedule (:05/:35, claude-code) since 2026-10-28, chains itself through a `repository_dispatch` sent with an app token that can write Contents only, and can still be dispatched; it does not run Copilot CLI.
4. For the selected **GitHub issue-assigned coding agent**, provision
   `COPILOT_DISPATCH_TOKEN` only in `copilot-bridge`. GitHub requires a real
   user-to-server token; its fine-grained permission requirements include
   Metadata read and Actions/Contents/Issues/Pull requests read/write
   ([official API contract](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api)).
   An installation token or Actions `GITHUB_TOKEN` is not a substitute. Do not
   collect credentials in task comments or give this dispatcher token to coding
   workers. The bridge checks native Copilot's assignability before mutation.
   The `copilot` worker environment needs Astrid OAuth for setup and preflight.
   Repository coding-agent MCP settings need a separate connection: the GitHub
   Copilot setup card in Astrid generates hosted HTTP configuration and a
   Copilot-bound token to save as an Agents secret. Alternatively, register
   `node mcp/astrid-mcp-launch.js` with OAuth credentials available to the agent
   and build the MCP transport. Setup alone does not register MCP. Validate real
   task reads and signed writes.
   Hosted MCP now resolves declared write identities through the authenticated
   queue even on a fresh request, not merely a previous process-local poll.
   Pull-request setup CI builds the test environment and MCP transport without
   checking the live account's activation state. Actual Copilot startup and
   manual setup dispatches retain the fail-closed polling-mode check; passing
   PR CI does not mean the worker has been activated.
5. Run `native-copilot-bridge.yml` with its default `dry_run=true`. Confirm its
   version-1 artifact, exact board, no claims/comments/assignment, and explicit
   unread-channel warnings. Then smoke one **Copilot-assigned Ready** task and
   one human handback/reply before enabling `ASTRID_NATIVE_COPILOT_ENABLED=true`.
   The bridge intentionally leaves unassigned Ready work to the existing Claude
   worker. Existing grants may lack `chat:read`; task replies work without it,
   list chat does not. `comments:read/write` and `tasks:read/write` are required.
6. For independent Copilot review, create a Web **Ready** task assigned to
   `copilot` with the Claude PR URL and exact head SHA, requesting a review report
   on that task. Keep it separate from the implementation task. This uses the
   same claim and attention path; it does not let a review task merge/deploy.
   Automatic creation or mandatory approval enforcement of review tasks is not
   enabled by this PR.
7. Provision a separate `release` environment with Astrid OAuth (no DB or harness
   credentials), and smoke `agent-ship.yml` with its default `dry_run=true`.
   Validate an eligible cloud handoff and a deliberately held PR before setting
   `ASTRID_SHIP_ENABLED=true`. The ship job's built-in token has Contents/PR/Actions
   write; only `production-deployment.yml` obtains production environment secrets.
   A pending migration remains a human decision and is never approved by a
   conversational handback reply.
8. Reconcile the live Web list description before activating autonomous merges
   or previews: it still requests human approval and contains an old absolute
   checkout path. Repository support is not permission to ignore that board
   policy. Do not silently change the list or weaken account protections.

### Native dispatch and return-path boundaries

`scripts/native-copilot-bridge.ts` defaults to read-only; `--execute` is explicit.
Its target comes from the run, not the script (ADEV-102): the repository is
`GITHUB_REPOSITORY`, the origin is `ASTRID_API_URL` or the brand origin, and the
board is `--list`/`ASTRID_OAUTH_LIST_ID` (repo variable `ASTRID_WEB_LIST_ID`;
the owner's web board is the default only in Graceful-Tools). Another board must
also be in `FIXALL_CLAIM_BOARD_IDS` (repo variable) and in the server's own
`FIXALL_CLAIM_BOARD_IDS`, which authorizes every claim.
An inert GitHub issue mirror is created before the exclusive exact-board claim,
then the documented REST assignment starts **GitHub's built-in agent**. At most
one new session starts per tick. Issue mapping, attempt records and reply
deduplication live in Astrid/GitHub, not an ephemeral runner file. A lost
claim is distinguished from a lost claim response by an agent-authored
board/task/repository/issue binding committed transactionally with the claim.
An inert mirror never permits adopting another Copilot session's Doing task.
A lost
assignment response is reconciled from the existing assignment before retrying;
three unconfirmed attempts stop and atomically move a still-owned, version-matched
Doing task to the Inbox (still Copilot's; a `pause` claim). An agent-signed Astrid notice exposes that blocker.
Exhausted tasks remain held without blocking other candidates or replies; the
tick reports their failures after processing the remaining candidates.
An assigned issue with no linked open PR and no issue activity for three hours
is likewise parked with an Astrid notice. This watchdog never cancels or starts
another native execution; it does not mistake assignment acceptance for progress.

The bridge mirrors native agent comments and PR descriptions/heads into the
source task. New human task replies are batched into one `@copilot` comment on
the proven native PR, with exact task/PR/head metadata and idempotency markers.
Replies before a linked PR exists remain pending, not falsely acknowledged.
Handed-back tasks (Inbox, assigned to a human) require the shared atomic resume claim first.
Malformed/duplicate/unowned mappings, changed heads and truncated history fail
closed. No task text is evaluated as a shell command or release authorization.

**Not yet activated or supplied:** a live authorized-token smoke test, repository
MCP configuration, automatic creation/mandatory enforcement of independent
review tasks, and automatic ship qualification of GitHub-controlled `copilot/`
PR branches. The generic ship registrar currently accepts only its verified
`agent/<harness>/AWTD-...` handoffs. Closed native issues/PRs are not automatically
reassigned to start another agent. Native CI may also need GitHub's workflow
approval setting; this change does not bypass it. An authorized operator must
handle those boundaries until separately reconciled and smoke-proven.

CLI cloud wake state is keyed by harness and branch, written only by worker slot 1
(the one slot that answers the inbox, ADEV-26), and saved after success **or failure**. Actions cache is backed by
30-day run artifacts; corrupt retained state fails loudly rather than resetting
retry limits. After all retained history expires, the first new run explicitly
starts fresh wake memory. Worker and ship outputs remain available as artifacts
on failures. The unfinished-work finalizer preserves clean-but-unpushed commits
as well as dirty WIP, moving main/detached work to a recovery branch rather than
pushing main. It writes `.agent-output/recovery.bundle` and `recovery-head.txt`
before attempting the push, so a rejected push still leaves the local commits
in the retained run artifact. The bundle is incremental against origin's fetched
history; restore it in a checkout containing that history.
A runner lost before finalizers is recovered by a later stale-Doing
sweep; unpushed work on a destroyed host cannot be recovered.

## The second Mac (ADEV-377)

Jon decided on 2026-11-28 that a **dedicated second Mac** runs the unattended Mac-only web
duties, so his MacBook runs nothing unattended. Cloud runs hand a task back as `needs-mac`
(ADEV-363) when the environment blocks them; this is the machine that takes it.

`cc.astrid.fixall-mac` (`scripts/launchd/cc.astrid.fixall-mac.plist.template`, running
`scripts/fixall-mac-loop.sh`) starts a narrow `claude -p` at :10 and :40 that does **only**:

1. the landing sweep for held PRs that already carry a passing `agent-security-review`;
2. `[mac]` and `needs-mac` tasks;
3. `LONG-RUN` tasks;
4. answering cloud runs' questions about production facts.

It takes the same working-tree lock as every session (`scripts/fixall-session.ts`) and holds the
Mac awake with `caffeinate -w <claude pid>`. `cc.astrid.user-feedback` (the daily intake,
`npm run feedback:pull`) moved into the same setup. The old general loop,
`cc.astrid.fixall-web`, is `install-default: skip`, so `install.sh` cannot bring it back.

**Claude sign-in (ADEV-1766).** The loop gives `claude`, and no other process it starts, the
year-long token that `npm run fixall:sign-in` in astrid-ios saves at
`~/Library/Application Support/Astrid/claude-sign-in/token` (`scripts/lib/claude-sign-in.sh`). The
file must be yours and mode 0600; otherwise the log says it is not used. Without it, `claude` uses
the Mac's own login, as before. Messages on that Mac do not read this file: run
`astrid-agent chat --install --claude-token` and paste a token from `claude setup-token`
(packages/astrid-sdk/README.md).

**No web build on this Mac for a landing sweep (ADEV-1144).** The Mac also runs iOS CI, and on
2026-12-23 a loop's `npm run predeploy` beside a CI job took it to load 75 on 8 cores. The
sweep lands through `agent-ship.yml`, whose GitHub-hosted runners run the gates; the loop's
prompt forbids `predeploy` / `build:next` for it. Only `[mac]` / `needs-mac` and `LONG-RUN`
work, which a cloud run cannot do, may build here. The loop also **skips its tick**
(`RESULT: SKIPPED — a GitHub Actions job (Runner.Worker) is running`) while a Runner.Worker
process exists (`scripts/lib/runner-busy.sh`, covered by `tests/rules/launchd-second-mac.test.ts`).
The script keeps one `cleanup` trap for the machine lock, the tree lock and the heartbeat.

**Landing goes through the GitHub ship workflow, not local production credentials.** This Mac's
`.env.local` is **dev-only**: no `DATABASE_URL_DIRECT`, no Vercel token, no production keys. A
production fact it is asked for comes from the deploy workflow's output or `/api/health`.
The intake job's keys (`APPLE_ASC_*`, `ASTRID_FEEDBACK_LIST_ID`, `ANTHROPIC_API_KEY`) are the
only extra it holds.

### Setup (a person does this once, on the second Mac)

```bash
git clone git@github.com:Graceful-Tools/astrid-web.git ~/src/astrid-web   # NOT ~/Documents, ~/Desktop, ~/Downloads
cd ~/src/astrid-web
claude login                                                               # the CLI subscription
./scripts/bootstrap-agent-machine.sh --role second-mac                     # tools, npm ci, MCP build, settings, launchd jobs
# fill in the dev-only .env.local it names (Astrid OAuth client + intake keys; nothing from production), then re-run it
launchctl kickstart gui/$(id -u)/cc.astrid.fixall-mac
tail ~/Library/Logs/astrid-fixall-mac.log                                  # must end in a RESULT: line
```

If the log stays empty while the job reads `state = running`, macOS is waiting on a file-access
consent: move the checkout out of the protected folders, or grant access once when prompted.
Then remove the MacBook's copies: `launchctl bootout gui/$(id -u)/cc.astrid.fixall-web` and
`cc.astrid.user-feedback`, and delete their plists from `~/Library/LaunchAgents`.

## Migration steps

1. ✅ Production DB secrets moved to the `production` environment; previews no longer fall back to them (#515).
2. ✅ Shared setup action, `copilot-setup-steps.yml`, and `agent-run.yml` (#516). The first
   real run, AWTD-1364, opened PR #518 in about a minute.
3. ✅ Harness-neutral `/fixall` (`docs/FIXALL_WEB.md`), with adapters pointing to it (#516).
4. ☐ Smoke/activate `agent-ship.yml` and the shared reply/resume API after deployment.
5. ☐ Smoke/activate additional Copilot web work and reviews alongside the cloud
   Claude worker.
6. ✅ Android's host: the Windows device, through spill (2026-12-06); the Mac's Android loop retired (ADEV-729).
7. ☐ Update and verify the existing Apple/Windows launchers on their actual devices. Windows: the
   loop's heartbeat and machine lock verified live on 2026-12-05; the unattended set-up is Windows
   task 43a4856c, and board spill (`--spill-board web`, only once the machine is dev-only) is fe3e13a9.

## Setup a person has to do

The cloud agent's credentials live in **`.env.cloud`** in your checkout. It is never
committed, and neither is any template of it (`.gitignore`: `.env.cloud*`). The keys are
listed at the top of `scripts/push-agent-env.sh`. Fill it in, then upload it:

```bash
claude setup-token                    # Max-plan token → CLAUDE_CODE_OAUTH_TOKEN in .env.cloud
scripts/push-agent-env.sh             # → GitHub `agent` environment (secrets + variables)
```

The script refuses a file that names a production key or value, or a key it doesn't know.

**Renewing only the Claude token?** Set it on the `agent` environment:
`gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo Graceful-Tools/astrid-web --env agent`. The
environment's copy overrides a repo-level secret of the same name, so setting the repo one changes
nothing. On 2026-11-24 it was renewed twice that way while the runs kept reading the revoked
2026-10-25 environment copy (ADEV-235).

- **Agent GitHub tokens: two apps (ADEV-364, 2026-11-28; split 2026-12-05).**
  - **Astrid Agent Coder** (`CODER_APP_ID`, `CODER_APP_PRIVATE_KEY`, `agent` environment only):
    what coding jobs use. `agent-run` gets astrid-web and astrid-core with Contents + Pull requests
    write and Actions read (so `npm run ci:logs` can read failed-check logs); its chain job gets
    Contents write only (a `repository_dispatch`); `credential-expiry` probes it read-only. The app
    holds **no Workflows permission at all**, so a coding job cannot push a workflow change, and it
    is not an admin. Agent PRs from the cloud are authored by `app/astrid-agent-coder`.
  - **Astrid Agent CI** (`AGENT_APP_ID`, `AGENT_APP_PRIVATE_KEY`, `release` environment only, which
    admits only `main`): the ship bot. It merges core and sibling-repo handoffs
    (`ASTRID_CORE_GH_TOKEN`, `ASTRID_SIBLING_GH_TOKEN`) and is **the workflow lander**
    (`ASTRID_LANDER_GH_TOKEN`: astrid-web and astrid-core, Contents + Pull requests + Workflows
    write). No coding job can mint it.
  - The personal `AGENT_GH_TOKEN` they replaced was deleted on 2026-11-28.
- **The workflow lander (2026-12-05).** Jon: no GitHub visits, without being in the loop for every
  workflow file. `scripts/lib/workflow-tier.ts` reads the changed **lines** of a PR's `.github/`
  files. A change that touches no security declaration (`permissions:`, `secrets`, `environment:`,
  triggers, `runs-on:`, the job token, checkout credentials, an event-named ref, an app token's
  source, or an action that is not a commit-pinned `actions/*` / `github/*` or a local one) lands
  like code: green checks plus a passing `agent-security-review` (`.github/` is a sensitive path).
  Anything else, and every change to a guard file (`agent-ship.yml`, `production-deployment.yml`,
  `agent-security-review.yml`, `CODEOWNERS`, `workflow-tier.ts`), waits for the owner's
  "1 — Land it" on the merge card in Astrid; then the ship bot merges it with the lander token at
  the approved head. It fails closed: an unread diff or a rename is a person's call. **astrid-core
  is in scope** (the token covers astrid-web and astrid-core; `coreLander` in
  `scripts/land-and-deploy.ts`). Other sibling repos' workflow PRs (iOS, Windows, Android) keep
  their hold. A local `npm run fixall:held` holds no lander token, so it reports every workflow PR
  as unmergeable. Trust the Agent ship run, not the dry run (ADEV-677). Core's wasm size budget
  lives in `scripts/wasm-budget.json`, not in `ci.yml`, so raising it never touches `.github/`.
- `review` environment (2026-12-05): only `CLAUDE_CODE_OAUTH_TOKEN`, for `agent-security-review`,
  which runs on `pull_request` from any branch. That is what lets `agent` admit only `main`.
- `agent` environment: created 2026-10-24 with the Astrid OAuth client and
  `ASTRID_FIXALL_MAX_TASKS`. It still needs `CLAUDE_CODE_OAUTH_TOKEN`; Codex also needs
  `CODEX_AUTH_JSON` and `CODEX_VERSION`.
- `copilot` environment: nothing from production, ever.
- Check each harness's plan limits before putting it on a schedule. Claude runs draw on
  the Max plan that interactive sessions also use.
