# Recurring review: production advisories

Follow the protocol in `docs/RECURRING_REVIEWS.md` (lock, read-only, no invented numbers, dedupe,
summary, `RESULT:` line, complete). This file adds what is specific to this review.

## The question

**Is any package in the production dependency tree covered by a known advisory?** That question
only. Production only, because a bare `npm audit` mixes in the dev toolchain, where a finding in
`vitest` reads exactly like one in `next` and drowns the signal.

Why it is its own task: it once lived inside a broader recheck whose command could not see a
production advisory at all. Two critical unauthenticated RCEs in `next` then sat in production
for weeks while that recheck reported "nothing urgent". The fix turned out to be a patch bump
inside an already-accepted range (AWTD-909).

## Not in scope

- Dev-tree advisories. Nothing there ships.
- Code-level security (authorization, injection, secrets in code): the deep review, lens 1.
- A version falling back below a floor already cleared: `tests/rules/production-tree-has-no-known-rce.test.ts`
  ratchets that in `npm run predeploy`, offline.
- Whether the audit tool itself works: `tests/rules/production-advisory-audit-can-see.test.ts`.

## Commands

```bash
git fetch origin main && git checkout --detach origin/main   # audit what main ships
npm ci                                                         # the lockfile, not a stale node_modules
npm run audit:prod; echo "exit=$?"                               # don't pipe it: a pipe loses the exit code
```

Main is not necessarily what production runs, because deploys are dispatched separately. If
production serves a different commit **and** its lockfile differs, audit that too, and record
both SHAs:

```bash
PROD=$(curl -s https://astrid.cc/api/health | jq -r .commitSha)
git fetch origin "$PROD" 2>/dev/null; git diff --quiet "$PROD" origin/main -- package-lock.json && echo "same lockfile" \
  || { git checkout --detach "$PROD" && npm ci && npm run audit:prod; echo "exit=$?"; git checkout --detach origin/main; }
```

A finding fixed on main but still in production is filed as "deploy the fix", not as an upgrade.

In a fresh worktree `npm ci` is a full install. Its `allow-scripts` warnings (fsevents, prisma,
unrs-resolver) are expected and don't affect the audit.

`npm run audit:prod` is `scripts/audit-production-advisories.ts`. It reads the resolved tree in
`package-lock.json` filtered to what ships, plus the registry's bulk advisory endpoint, and prints
severity counts and each finding with its declared range. Use it, **not** `npm audit --omit=dev`.
`npm audit` isn't pre-approved for unattended runs, and `npm audit fix` shares its prefix, so it
must not be granted.

Exit codes, and what each means:

| Exit | Meaning | Do |
|---|---|---|
| `0` | Clean | Summarise and complete. |
| `1` | Critical or high found | File (see below), then complete. |
| `3` | **UNKNOWN**: the tool could not prove advisories are visible. It checks a known-vulnerable canary (`next@16.3.2`) first. | **Never record a clean week.** Report what failed (network, a changed response shape, a range the matcher refused) as `RESULT: FAILED`. If the tool is broken, fix it under step 11 of the protocol. |
| other | The command itself failed | `RESULT: FAILED` with the error. |

After any dependency bump lands, re-run the audit rather than trusting a transitive dependency
to follow its parent. `sharp` did not follow `next` in AWTD-909, because an override was
already satisfied by the vulnerable version.

## What to file

- **Cap:** one task per advisory id at critical or high. Moderate and low go in the summary only.
- **Prefix:** `[advisory]`.
- **Priority:** 3 for a critical with a production path (RCE, auth bypass), 2 for other high.
- **Each task states:** the advisory ids, package, installed vs fixed version, the declared range
  in `package.json`, and **whether the fix is inside that range**. If it is, the fix is a lockfile
  refresh (`npm update <pkg>`), which is much cheaper than an upgrade decision, so say so in the
  title. Include the path from a direct dependency, and a done-when that repeats `npm run audit:prod`.

## Done when

The summary's Numbers section shows `npm run audit:prod` with its exit code and severity counts
(critical / high / moderate / low), compared with last week. Every critical or high finding has
an open `[advisory]` task, either filed this run or already open. The task is completed with a
`RESULT:` line.
