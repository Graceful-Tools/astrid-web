# The Algorithm — apply it before adding to the dev process

Requested by Jon Paris (ADEV-409, 2026-11-29): *"Ask these in our process before adding new
things"*, scoped to the **whole dev process** (CI and security checks, the fixall loop, the ship
bot, and the docs agents read).

The order matters. Do not optimize or automate a step that should have been deleted.

1. **Question every requirement.** Name the *person* who asked for it (Jon, or the task id and
   its author), not a team or "security". If nobody can be named, it has no owner to defend it.
   Requirements from smart people (including Jon, and including earlier agents) get questioned
   *more*, not less.
2. **Delete what you can.** If nothing you cut ever comes back, you did not cut enough. Expect
   to re-add roughly 10%. Each deletion is its own small PR so it can be reverted alone.
3. **Simplify and optimize what remains** — only after 1 and 2.
4. **Accelerate cycle time** — the biggest bottleneck first, only after 1–3.
5. **Automate last**, once the process is proven, simple and fast.

## Gate for new process (workflow, CI job, check script, gate, doc section, agent rule)

Put these answers in the PR description or task comment. Answer them before writing the thing.

| # | Question | Answer must contain |
|---|----------|---------------------|
| 1 | Who asked for it? | A person's name and the task id |
| 2 | What does it catch that nothing existing catches? | The existing checks it overlaps, and a real past failure it would have caught |
| 3 | What can be deleted instead (or in the same PR)? | A named deletion, or why none |
| 4 | What does it cost per PR / per run? | Minutes and any flake rate |
| 5 | Is it a manual process proven by hand first? | Do not automate a step nobody has done twice |

## First inventory (ADEV-409, 2026-11-29)

This is **a list of questions to answer, not a list of findings.** It was built from the file
tree and workflow triggers only. Median minutes, 30-day failure history and who-asked-for-it
need `gh run list` / `git log` data, which the unattended runner could not pull. Nothing below
has been deleted. Jon picks; each pick becomes its own Ready task.

Size today: 22 workflow files, about 290 entries in `scripts/`, and 3,000+ lines across
`ASTRID.md`, `docs/FIXALL_WORKFLOW.md`, `docs/FIXALL_WEB.md` and `docs/CLI_OPERATIONS.md`
that every agent run reads.

### Likely overlaps (step 2 candidates)

- **`predeploy.yml` vs `unit-tests.yml` vs `e2e-tests.yml`.** `predeploy.yml` is
  `workflow_dispatch` only and has four modes (standard / quick / full / simple). Its
  typecheck, lint and unit tests repeat `unit-tests.yml` and its "full" mode repeats
  `e2e-tests.yml`. Question: does anything still dispatch it? If not, delete it.
  Answered 2026-12-29: yes, the ship bot, on every batch it tests (ADEV-1502). Keep `standard`.
- **`fixstuff.yml` vs `fixall.yml`.** Both `workflow_dispatch`. `fixstuff` is the interactive
  "let's fix stuff" flow; `fixall` is the unattended one. Question: who still dispatches
  `fixstuff` on a runner?
- **`native-copilot-bridge.yml`, `copilot-setup-steps.yml`.** Copilot-specific; the fleet
  doc lists which harnesses run. Question: is Copilot still part of the fleet?
- **Dependency security trio:** `security-gates.yml` (Socket on push/PR), `socket-gate-reusable.yml`,
  `auto-fix-vulnerabilities.yml` (scheduled) and `npm run deps:add` (Socket at install time).
  Socket is consulted at three stages. Question: which of install-time, PR-time and scheduled is
  the one that has actually blocked something?
- **Preview vs production deploy** (`preview-deployment.yml` 556 lines,
  `production-deployment.yml` 717 lines). Both are large; question which steps repeat
  `unit-tests` / `predeploy` work already green on the commit.
- **Release/publish workflows** (`release-image`, `image-tag-published`, `self-host`,
  `publish-astrid-sdk`, `publish-openclaw-astrid-channel`). Question whether every published
  artifact has a named consumer.
- **`agent-security-review.yml`** runs per PR alongside `security-gates.yml`. Question what it
  finds that Socket plus the repo's lint and reuse checks do not.
- **Check scripts:** `check:reuse`, `check:api-boundaries`, `check:docs`, `check:agent-docs`,
  `check:design`, `check:bundle`, `check:unimported`, `check:risk-controls`,
  `check:production-ready`. Question each for a named requester and a failure it caught.
  `check:production-ready` (a pre-production checklist) looks the likeliest to overlap `predeploy`.

### The agent-read docs (a cost on every run)

`ASTRID.md`, `FIXALL_WORKFLOW.md`, `FIXALL_WEB.md` and `CLI_OPERATIONS.md` are read in full by each
unattended run. Several rules in them carry history ("this rule has been wrong FOUR times") that
belongs in git, not in the prompt. Question each rule for a named requester; move history out.

### Order of work

1. Jon reviews the candidates above; fill in the data (named requester, minutes, last failure).
2. Delete in small PRs, one per item (step 2).
3. Only then simplify, speed up and automate (steps 3–5).
