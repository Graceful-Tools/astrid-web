# Recurring review: test suite audit

Follow the protocol in `docs/RECURRING_REVIEWS.md` (lock, read-only, no invented numbers, dedupe,
summary, `RESULT:` line, complete). This file adds what is specific to this review.

## The question

**Is the test suite catching regressions cheaply, and where is it not?** Four parts, in Jon's
words when he asked for it: tests to **remove** (dead, irrelevant, redundant), tests to
**improve** (weak, flaky, slow, pinning spelling instead of behaviour), tests to **add**
(including end-to-end), and **ratchets** to tighten.

Weekly (Jon, 2026-12-26). It was every two weeks because a weekly run found almost nothing new, so
expect quiet weeks: filing nothing is a good outcome, and padding the board is not.

## Not in scope

- Whether a specific feature is correct: that is a bug, filed by whoever finds it.
- CI pipeline speed and agent time lost to red CI: the workflow audit.
- Production performance budgets: the deep review, lenses 4–6.
- Dependency advisories: production advisories.
- Property tests and bounded proofs of the shared rules in astrid-core (`cargo xtask verify-rules`): rule verification.

## Commands

Run from a detached `origin/main` with fresh dependencies (`git checkout --detach origin/main && npm ci`).
Record each output in Numbers. Compare with the previous summary on this task.

```bash
# 1. Size and health of the unit suite (5–10 min). The totals print above the coverage table,
#    so save the log and grep it rather than tailing it.
L=$(mktemp); npx vitest run --coverage --reporter=dot > "$L" 2>&1; grep -E "Test Files|Tests |All files|Statements|Branches|Functions|Lines" "$L"
#    record: files, tests passed / failed / skipped, statements / branches / functions / lines %

# 2. Skips and todos, which rot silently (the risk-controls test holds skip strings as fixtures)
grep -rnE "\b(it|test|describe)\.(skip|todo)\(" tests e2e | grep -v check-test-risk-controls.test.ts | wc -l
grep -rnE "\b(it|test|describe)\.(skip|todo)\(" tests e2e | grep -v check-test-risk-controls.test.ts | head -40

# 3. Prisma mocking: a growing count means tests are written against mocks, not behaviour
grep -rl "vi.mock('@/lib/prisma'" tests | wc -l

# 4. Ratchets: each budget and the measured value
ls tests/rules/*ratchet*.test.ts
npx vitest run tests/rules --reporter=dot 2>&1 | tail -15
#    then, per ratchet file, read its BUDGET constant and how it counts. Ceilings go DOWN to the
#    measured value. The coverage floors in vitest.config.ts are the opposite kind: they go UP to
#    about a point under the coverage measured in command 1.

# 5. Flakes over the last 7 days. Main jobs are rarely re-run, so "failed then passed on the same
#    sha" seldom shows up. A flake is the same test failing on several branches, or a main failure
#    that the next near-identical sha passes.
SINCE=$(date -u -v-7d +%F 2>/dev/null || date -u -d '7 days ago' +%F)
gh run list --workflow unit-tests.yml --limit 1000 --created ">=$SINCE" --status failure --json databaseId,headBranch,headSha
gh run list --workflow e2e-tests.yml  --limit 1000 --created ">=$SINCE" --status failure --json databaseId,headBranch,headSha
#    failing test names (ESLint warnings also say "Error:", so match the runners' markers):
gh run view <id> --log-failed | grep -E " FAIL |✘|\) \[.*\] › " | head

# 6. The other test gates still pass
npm run check:test-clock
npm run check:risk-controls

# 7. End-to-end coverage against routes. Pages live under app/[locale]/ and route groups, so
#    strip those segments before matching a page path against the paths specs visit.
ls e2e/*.spec.ts | wc -l
find app -name page.tsx | wc -l
```

Start incremental: check that the last run's filed tasks landed, then spend the depth on the most
consequential code that changed since then. Counts are triage hints, not proof. A route no test
names can still be exercised through a shared service or a contract test, and a source-string
ratchet can't establish runtime behaviour.

Then read, don't just count:
- **Remove:** tests that assert only that a mock was called, duplicate another test's case, or
  cover deleted code. Prove "deleted" by searching for the subject.
- **Improve:** tests over the source-pin budget (`tests/rules/source-pin-tests-ratchet.test.ts`),
  tests with `setTimeout`/sleeps instead of fake timers, and flakes found in command 5.
- **Add:** user flows with no `e2e/` spec. Recent production bugs (Done tasks in the last 7 days
  whose title starts with "Fix" or carries a bug label) that have no regression test naming them.
- **Ratchets:** any budget above its measured value. Lower it to the measured value.

Two tests every finding must pass:
- A proposed **deletion** names the behaviour that stays covered elsewhere, and where.
- A proposed **new test** must be able to fail for the regression it claims to catch. Say how
  you'd break the code to see it go red.

## Standing non-findings

- `tests/rules/` reads source on purpose; repo-scanning rules are its job, so they are not source pins.
- Live and Postgres suites (`vitest.live.config.ts`, `vitest.postgres.config.ts`) are opt-in by
  design and are not "skipped tests".

## What to file

- **Cap:** 5 tasks per run. Rank by regressions caught per hour of work. Batch the trivial ones:
  "Lower 3 ratchet budgets to their measured values" is one task.
- **Prefix:** `[test-audit]`.
- **Each task names** the exact test files or flows, the evidence (the command and output, or
  `file:line`), the change, and a done-when that is checkable (e.g. "budget is N; test fails at
  N+1").
- A flake gets its own task, with the failing test name and two run ids that show it.

## Done when

The summary's Numbers section has all seven commands' results with deltas against the last run,
and each of the four parts (remove / improve / add / ratchets) has filed tasks or an explicit
"nothing worth filing, because …". The task is completed with a `RESULT:` line.
