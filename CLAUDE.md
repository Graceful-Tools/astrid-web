# Claude Code — Astrid Web Operational Adapter

*Local Claude Code CLI workflow for the Astrid web app.*

**Repository:** https://github.com/Graceful-Tools/astrid-web
**iOS app (separate repo):** https://github.com/Graceful-Tools/astrid-ios

This is a thin adapter. It holds only the Claude-Code-specific bits. Everything else
lives in exactly one place:

- **[ASTRID.md](./ASTRID.md)** — project architecture, code patterns, and the per-task
  coding workflow (read by ALL agents; **read it before writing code**).
- **[docs/CLI_OPERATIONS.md](./docs/CLI_OPERATIONS.md)** — deploy, "ship it", "let's fix
  stuff", quality gates, OAuth, pre-approved commands.

> **Do not duplicate architecture or ops into this file.** Duplication across CLAUDE.md /
> AGENTS.md is exactly how these docs drifted (a broken `Claude→Codex` copy). When
> something shared changes, change it in ASTRID.md or docs/CLI_OPERATIONS.md.

---

## Critical rules

1. **Pushing to `main` does NOT ship. A deploy runs only when something dispatches the workflow:** the
   ship bot after green gates, an agent after green gates (rule 3), or Jon. True by
   construction since 2026-08-18 (#204): `.github/workflows/production-deployment.yml`
   is `workflow_dispatch` only. Deploy from the Actions tab or with
   `./scripts/deploy-preview.sh --production` (code only, no migrations).
   - **Do not report work as shipped because you pushed.** Merged code sits on
     `main` until something dispatches the workflow: a person, an agent after green
     gates (rule 3), `agent-ship.yml` after it lands an eligible agent PR
     (`ASTRID_SHIP_ENABLED=true`), or an approved deploy card. Check
     `gh run list --workflow=production-deployment.yml` before dispatching, and
     verify `commitSha` on `/api/health`.
   - Prisma migrations apply during that **workflow** (`DATABASE_URL_DIRECT` is
     Production-scoped). Verify migration impact against production data before
     deploying.
   - Until #204 the same workflow ran on `push: [main]` (no path filter) and on
     `pull_request: closed` — so merging shipped and migrated, and closing a PR
     *unmerged* deployed too. Do not restore either trigger without deciding that
     merging should ship.

   > This rule has been wrong FOUR times, three of them by inferring the trigger
   > from the Vercel deployment list — where an Actions deploy appears as
   > `source=cli` and reads as "a human did this". One version said "deploys are
   > MANUAL" on the strength of a check made 2m40s into a ~10-minute pipeline.
   > **Read `.github/workflows/production-deployment.yml` and `gh run list
   > --workflow=production-deployment.yml`** — never the deployment list, never
   > this rule from memory. (docs/CLI_OPERATIONS.md §0)
2. **NEVER** run `vercel pull` / `vercel link` / `vercel env pull` — they overwrite
   `.env.local`. Only *push* deployments.
3. **Push finished work without asking — and deploy it when the gates are green.** Pushing
   `main` ships nothing (rule 1), so it is how work becomes reviewable — one push at the end
   of a run. Shipping used to wait for "ready to ship it?"; since 2026-10-13 it waits for
   evidence instead: `npm run predeploy` green on the **merged** commit, then dispatch the
   workflow and verify `commitSha` on `/api/health`. **A task is not finished until production
   serves it; it then waits in Testing and only a person moves it to Done** (docs/FIXALL_WORKFLOW.md
   → *Work on `main` moves to Testing*). Two exceptions keep asking: a **destructive or data-rewriting migration**
   (`DROP`/`RENAME`/`SET NOT NULL`/`UPDATE`/`DELETE` — it applies before the new code is live;
   additive migrations ship like code) and a **red gate**.
   (Jon, 2026-09-06, 2026-10-13 and 2026-11-15; docs/CLI_OPERATIONS.md §0–§1)
4. **Bug fixes are TDD:** RED regression test (name the task id) → green → `npm run predeploy`.
   Auth changes → run the full suite before committing. (ASTRID.md → Coding Workflow)
5. **Tasks use the `listIds` array field** (not `listId`); the API uses the `X-OAuth-Token`
   header (not `Authorization: Bearer`).
6. **Reuse before you write.** Never inline owner/admin checks or hardcode user-facing
   copy — use the `lib/list-permissions.ts` helpers and i18n keys. Run `npm run check:reuse`.
   Full rules: ASTRID.md → *Agent Working Agreements → Code Reuse & Consistency* and
   [docs/CODE_REUSE_AND_CONSISTENCY.md](./docs/CODE_REUSE_AND_CONSISTENCY.md).
7. **Ready by default; only high risk waits for Jon** (2026-11-15). File issues you find
   straight to **Ready**, never "Inbox so Jon can promote it". Take the recommended option on
   low-risk choices and record it; shared-design implementation, system/performance work and
   cleanup need no review. High risk = destructive DB changes, user-data loss or exposure,
   money or acting as Jon outside the repos, credentials only Jon holds.
   (docs/FIXALL_WORKFLOW.md → *Autonomy*)

8. **Rules every harness carries:** never print secrets and never merge your own PR
   (docs/FIXALL_WORKFLOW.md → *Rules every harness carries*).

---

## Claude Code permissions (Claude-Code-specific)

Claude Code merges the tracked `.claude/settings.json` (shared permissions, deny list and the
secret-dump hook) with the per-machine `.claude/settings.local.json` (valid JSON — **no comments,
no trailing commas**). `scripts/bootstrap-agent-machine.sh` (or `.ps1`) sets up a new machine.

Validate at session start:
```bash
npm run validate:settings:fix   # checks .claude/settings.local.json, auto-fixes common issues
```

Pre-approved vs approval-required commands are listed in
[docs/CLI_OPERATIONS.md §6](./docs/CLI_OPERATIONS.md).

---

## Quick reference

| Need | Go to |
|------|-------|
| Architecture, code patterns, coding workflow | [ASTRID.md](./ASTRID.md) |
| Deploy / ship it / fix stuff / quality gates / OAuth | [docs/CLI_OPERATIONS.md](./docs/CLI_OPERATIONS.md) |
| /fixall and the task queue | [docs/FIXALL_WORKFLOW.md](./docs/FIXALL_WORKFLOW.md), then [docs/FIXALL_WEB.md](./docs/FIXALL_WEB.md) |
| Which machine and harness runs what, and where secrets live | [docs/AGENT_FLEET.md](./docs/AGENT_FLEET.md) |
| Full docs index | [docs/README.md](./docs/README.md) |
| Permissions config | [.claude/README.md](./.claude/README.md) |

---

*This file is for Claude Code. Codex reads [AGENTS.md](./AGENTS.md); cloud agents read
[CODEX.md](./CODEX.md) / [GEMINI.md](./GEMINI.md). All share [ASTRID.md](./ASTRID.md).*
