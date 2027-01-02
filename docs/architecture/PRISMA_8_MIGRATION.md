# Moving from Prisma 7 to Prisma 8

*ADEV-1411. Jon decided on 2027-01-01 to start now. Written the same day, from a trial of
Prisma 8.0.1 against our real schema and a throwaway Postgres. This file owns the plan; the board
tasks own their progress.*

## In short

- Prisma 8 is a different query API, not a new version of the one we use. Every query has to be
  rewritten, so this is a gradual move, with both versions running side by side.
- Prisma 8 can read our existing `schema.prisma`, so Prisma 7 keeps owning the schema and the
  production migrations until the last step.
- Nothing forces the date. Prisma 7.10.1 (2026-10-15) has no known advisory in `npm run audit:prod`,
  and 7.11 development builds are still published. We have **not** read Prisma's support policy:
  cloud runs cannot open prisma.io. Step 1 has a stop point for this reason.

## What we tested

| Question | Result on 2027-01-01 |
|---|---|
| Can both versions be installed together? | Yes. Socket passed all 49 new package versions. `temporal-polyfill` must be named explicitly, because our `.npmrc` sets `legacy-peer-deps` |
| Does Prisma 8 read our schema? | All 79 models, once three index lines are left out. It refuses `ops: raw("gin_trgm_ops")` on `Task.title`, `Task.description` and `Comment.content` |
| Does it match the migrated database? | One difference that matters: `Task.assigneeIds` is `NOT NULL` in the database, and Prisma 8 reads every Prisma 7 list as nullable. The three search indexes show only in strict mode |
| Do queries work? | Create, duplicate create, case-insensitive search, transaction rollback and delete all ran through a `pg.Pool` we supplied. Dates come back as `Date` |
| Do the types work? | Yes. The repo type-checks with the Prisma 8 types and a sample `Task` query included, in about 4 seconds |
| Does it need the database signed? | No. Unsigned, it logs `CONTRACT.SIGNATURE_MISSING` and carries on. Signing creates four tables in a new `prisma` schema, and is refused today because of `assigneeIds` |

Not tested: speed against Prisma 7, cold start on Vercel, the Next.js production build, and the Neon
pooler.

## What changes in the code

Files that mention the client: 114 in `app/`, 175 in `lib/`, 62 in `services/`, 46 in `scripts/`,
5 in `mcp/`, 450 in `tests/`. 363 test files mock `@/lib/prisma`.

| Prisma 7 | Prisma 8 | Watch for |
|---|---|---|
| `prisma.task.findMany({ where, include })` | `db.orm.public.Task.where(…).include(…).all()` | Every call is rewritten |
| `where: { id: undefined }` ignores the filter | Throws | Safer, but any code relying on it breaks. `.with(optionalFilters(…))` is for optional filters only, never for an access check |
| `error.code === 'P2002'` | `SqlQueryError`, with `cause.code === '23505'` | A missed check turns a handled duplicate into a 500 |
| `@default(cuid())` gives ids that start with `c` | Gives cuid2 ids, which start with any letter | `CUID` in `lib/legacy-api-usage.ts` would stop hiding those ids in usage records |
| `$transaction([a, b])` (14 places in `app`, `lib`, `services`) | No equivalent; use `db.transaction(async (tx) => …)` | One transaction cannot span both clients |
| `Prisma.TaskGetPayload`, `TaskWhereInput` | `ResultType`, `Shape`, `ShorthandWhereFilter` | Shared includes in `lib/task-query-utils.ts` feed many routes |
| `$queryRaw`, `Prisma.sql` | `db.raw.sql` with declared result columns | |
| `@next-auth/prisma-adapter` | None, so we write our own adapter | Needs `@prisma/client`; sign-in is high risk |
| `prisma migrate deploy`, `db execute`, `migrate resolve` | `prisma db migrate`, `db sign` | Used in the production, preview, e2e and image workflows |

Prisma 8 is ESM-only. Its config and control packages fail to load from a `.ts` script under `tsx`
here; a `.mts` script works.

## Decisions

Decided (agent, 2027-01-01). Jon can override any of them.

1. **Side by side, not one big change.** One pull request touching about 400 source files could not be
   reviewed or rolled back.
2. **Prisma 7 owns the schema and migrations until the last step.** No deploy workflow changes before
   then.
3. **Both clients share one `pg.Pool`.** `PrismaPg` and Prisma 8 both accept one, so an instance opens
   no more Neon connections than today.
4. **The Prisma 8 contract is generated, not committed.** It is about 1.9 MB. A script derives it from
   `schema.prisma` without the three search index lines and runs after `prisma generate`. Prisma 7
   still owns those indexes.
5. **Production is not signed until the last step.** That avoids a production write and the
   `assigneeIds` mismatch during the move.
6. **New rows keep today's id format** until the last step, so both clients write the same kind of id.

## Rules while both run

- A transaction, and every helper that takes its `tx`, moves in one pull request.
- A route keeps its response shape. Its existing tests pass before and after, apart from how they fake
  the database. Permission checks still go through `lib/list-permissions.ts`.
- Code whose tests only mock the client gets a real-database test in `tests/integration/postgres`
  before it moves. A mock cannot show that a rewritten query is right.
- New code in an area that has moved uses Prisma 8. A ratchet counts Prisma 7 imports, and the count
  never rises.
- Each step ships on its own and is reverted by reverting its pull request. No step before the last
  changes the database.

## Steps

| # | Step | Waits on | Task |
|---|---|---|---|
| 1 | Run Prisma 8 beside Prisma 7, move one read, measure it, then go or stop | none | [ADEV-1720](https://astrid.cc/t/ADEV-1720) |
| 2 | Find queries that pass `undefined` as a filter, still on Prisma 7 | none | [ADEV-1721](https://astrid.cc/t/ADEV-1721) |
| 3 | Shared pieces: errors, ids, transactions, query types, test support, ratchet | 1 | [ADEV-1722](https://astrid.cc/t/ADEV-1722) |
| 4 | Move tasks and comments | 2, 3 | [ADEV-1723](https://astrid.cc/t/ADEV-1723) |
| 5 | Move lists, projects and members | 2, 3 | [ADEV-1724](https://astrid.cc/t/ADEV-1724) |
| 6 | Move GitHub and Google sync, webhooks and jobs | 2, 3 | [ADEV-1725](https://astrid.cc/t/ADEV-1725) |
| 7 | Move agents, chat, notifications and everything left in `app`, `lib`, `services` | 2, 3 | [ADEV-1726](https://astrid.cc/t/ADEV-1726) |
| 8 | Move sign-in and OAuth, with our own NextAuth adapter | 2, 3 | [ADEV-1727](https://astrid.cc/t/ADEV-1727) |
| 9 | Move scripts, the MCP server and e2e setup | 2, 3 | [ADEV-1728](https://astrid.cc/t/ADEV-1728) |
| 10 | Switch migrations to Prisma 8 and remove Prisma 7 | 4–9 | [ADEV-1729](https://astrid.cc/t/ADEV-1729) |

Steps 4 to 9 can run at the same time. Each is likely to need several pull requests.

**Stop point after step 1.** Stop and ask Jon if the moved read is more than 20% slower at the median
or the 95th percentile, if cold start grows by more than 200 ms, if the production build or bundle
check fails, or if Prisma's support policy makes waiting clearly better.

**Step 10 needs Jon.** It changes how production is migrated, edits `.github/workflows/`, which a
cloud run cannot push, and signs the production database. It also has to settle `assigneeIds`, declare
the search indexes the Prisma 8 way without rebuilding them on live tables, choose the permanent id
format, and remove the Prisma `ignore` entries from `.github/dependabot.yml`.
