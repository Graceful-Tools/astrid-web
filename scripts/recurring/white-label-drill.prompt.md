# Recurring review: white label drill

Follow the protocol in `docs/RECURRING_REVIEWS.md` (lock, read-only, no invented numbers, dedupe,
summary, `RESULT:` line, complete). This file adds what is specific to this review.

## The question

**Could a partner install, upgrade, brand and run agents on what we ship, using only our docs?**

The machine part runs in GitHub: `.github/workflows/self-host.yml`, every Monday. This review reads
those runs, then does what no workflow can: it reads the partner docs as a partner would and checks
each claim against the code.

## Not in scope

- Advisories in what we ship: production advisories.
- General docs drift and architecture: the deep review. Only partner-facing docs count here.
- Flaky or missing unit tests: the test suite audit.
- Cutting a release. Say that one is due; a person decides.
- Real Azure: `azure-smoke.yml` is monthly and files its own task. Report its last result only.

## Commands

```bash
git fetch origin main --tags && git checkout --detach origin/main

# 1. The runs
for w in self-host.yml azure-smoke.yml image-tag-published.yml; do echo "== $w"; gh run list --workflow=$w --branch main --limit 3; done
RUN=$(gh run list --workflow=self-host.yml --event schedule --limit 1 --json databaseId --jq '.[0].databaseId')
gh run view "$RUN" --json createdAt,conclusion,jobs --jq '.createdAt, .conclusion, (.jobs[]|"\(.name): \(.conclusion)")'
gh run view "$RUN" --log | grep -E '❌|KNOWN GAP|Upgrading from'

# 2. How far a partner has to jump
REL=$(sed -n 's/^IMAGE_TAG=\([0-9.]*\)$/\1/p' docs/deployment/SELF_HOSTING.md | head -1)
git log -1 --format='released %cs' "v$REL"
git rev-list --count "v$REL..origin/main"
git diff --name-only --diff-filter=A "v$REL" origin/main -- prisma/migrations | grep -c 'migration.sql$'

# 3. What changed for a partner since that release
git diff "v$REL" origin/main -- lib/env.ts | grep -oE "^[+-].*name: '[A-Z0-9_]+'"
sed -n '/^## \[Unreleased\]/,/^## \[[0-9]/p' CHANGELOG.md
git log --since='8 days ago' --format='%h %s' -- lib/brand brands deploy docs/WHITELABELING.md docs/deployment lib/runtime-binding packages/astrid-sdk
npm run check:brands
```

If the newest scheduled `self-host.yml` run is older than 8 days, the schedule has stopped:
that is a finding.

## The reading, one part a week

Take the part after the one the last summary names, and say which part you took. Check every
command, variable, path and claim in it against the code on `origin/main`.

1. **Install:** `docs/deployment/SELF_HOSTING.md`, `AZURE.md`, `WHITE_LABEL_LAUNCH_CHECKLIST.md`.
2. **Upgrade and recover:** *Upgrades* in `SELF_HOSTING.md`, `WHITE_LABEL_COMPATIBILITY.md`,
   `WHITE_LABEL_BACKUP_DR.md`, and `CHANGELOG.md`: does *Unreleased* name every new variable,
   changed default and step an operator must take?
3. **Brand:** `docs/WHITELABELING.md`, `brands/README.md`. Look at screens added since the last
   run for text or behaviour that names Astrid, or one AI vendor, where a partner's should be.
4. **Agents:** `docs/architecture/RUNTIME_BINDING_PARTNER_GUIDE.md`,
   `docs/deployment/COPILOT_SELF_HOSTED.md`, `docs/specs/TEAM_AGENTS.md`, the custom agent docs
   page and `packages/astrid-sdk/README.md`: can a partner put their own agent behind tasks, and
   behind Messages?

## What to file

- **Cap:** 3 tasks.
- **Prefix:** `[white-label]`.
- **Priority:** 3 when an upgrade loses data or an install cannot start, 2 when a documented step
  fails or a partner cannot do what the docs promise, 1 for anything else.
- A failed scheduled run is always filed, with the failing check quoted.
- More than 45 days or 10 migrations since the last release: say "a release is due" in the summary,
  and file **one** task to prepare it (changelog, upgrade notes) if none is open.
- A `KNOWN GAP` line is not a finding while its task is open. If none is open, file it.

**Standing non-findings:** the runtime binding pilot is parked on purpose, with its gaps listed in
its guide. One deployment serves one organisation, by design.

## Done when

The summary gives the scheduled run's date, result and any `❌` or `KNOWN GAP` lines; the release's
age in days, commits and migrations; and the part of the docs read, with each wrong claim named or
"none wrong". The task is completed with a `RESULT:` line.
