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
| `error.code === 'P2002'` | `SqlQueryError`, with `sqlState === '23505'` | A missed check turns a handled duplicate into a 500 |
| `update`, `delete` and `findUniqueOrThrow` throw `P2025` | `updateFirst`, `deleteFirst` and `first` answer `null` | A `catch` for "not found" never runs. Check for `null` |
| `@default(cuid())` gives ids that start with `c` | Gives cuid2 ids, which start with any letter | `CUID` in `lib/legacy-api-usage.ts` would stop hiding those ids in usage records |
| `listMembers: { create: [] }` writes no one | `listMembers: m => m.create([])` fails | Leave the relation out when there is nobody to add |
| `$transaction([a, b])` (22 places left in `app`, `lib`, `services`) | No equivalent; use `prisma8Transaction(async tx => …)` | One transaction cannot span both clients |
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

## Shared pieces

Use these in every query that moves (ADEV-1722). Each file explains itself; this is the map.

| For | Use |
|---|---|
| "Already exists" and "not found", from either client | `isUniqueConstraintError` and `isNotFoundError` in `lib/prisma-errors.ts` |
| Ids | Nothing: `lib/prisma8.ts` gives new rows the ids Prisma 7 writes |
| Who is on a list or in a project, and whose agent an account is | `onList`, `offList`, `inProject`, `assignedTo` and `agentOwnedByOneOf` in `lib/prisma8-access.ts` (ADEV-1770). Never through `.with(optionalFilters(…))`, and never with an id that may be missing |
| A transaction | `prisma8Transaction` in `lib/prisma8-transaction.ts`: 5 seconds to start, 10 to finish. A helper that runs inside one takes a `Prisma8Transaction`. Pass `{ timeout }` for one that needs longer |
| A row lock (`SELECT … FOR UPDATE`) | `.where({ id }).forUpdate().first()` inside the transaction. It cannot be combined with `.include()` |
| A task, list or comment with its relations | `lib/prisma8-shapes.ts`, the twins of `lib/task-query-utils.ts` and `services/task-includes.ts`. For a user alone, `TASK_USER_COLUMNS` in `lib/user-select.ts` |
| "Insert unless it is there" | `createAndCount([row], { onConflict: 'skip', conflictOn: ['userId'] })`, the twin of `createMany` with `skipDuplicates`: `lib/reminder-settings.ts` |
| A list's project, for a permission check | `.include('project', projectAccess(models))` from `lib/prisma8-shapes.ts`, the twin of `PROJECT_ACCESS_INCLUDE` |
| `OR` in a filter | `const { or } = await import('@prisma/orm-postgres/orm-client')`, where it is used: the module is large, so do not import it at the top of a file |
| A JSON column | `toJsonColumn` in `lib/prisma-values.ts` fits both clients. `null` is SQL `NULL`, which Prisma 7 wrote as `Prisma.DbNull` |
| Faking the client in a unit test | `tests/helpers/fake-prisma8.ts`. `tests/setup.ts` applies it by default, so a test that still fakes only Prisma 7 fails with the query's name instead of reaching a database |
| Running a moved query on the real test database | `connectBothClients()` in `tests/integration/postgres/support/db.ts` |
| A rule that looks for writes in source text | `prisma8Write` in `tests/helpers/prisma8-writes.ts`. A rule that only knows `prisma.comment.create(` stops seeing a write once it moves |
| The count of files still on Prisma 7 | `tests/rules/prisma7-imports-ratchet-adev-1722.test.ts`. Lower its number when a file moves |

**Rewriting `$transaction([...])`.** Each entry becomes an awaited statement, in the same order, on
`tx`. A result taken by position (`const [, row] = …`) becomes the callback's return value. Where the
code first collects `writes` and then runs them, collect functions instead
(`writes.push(tx => tx.orm.public.…)`) and await each in a loop: a Prisma 7 write waits until the
transaction runs it, but a Prisma 8 one starts as soon as it is called.

**Types.** A list column such as `assigneeIds` is `string[] | null` in Prisma 8's types, though the
database never holds `null` there. So a Prisma 8 row does not fit a parameter typed as a Prisma 7 row:
move the function that takes it too, or give it a type of only the fields it reads. A single included
row, such as a comment's `task`, is also typed as possibly `null`, even when the column is required.

### Worked example

Registering an Android push token, from `lib/fcm-tokens.ts`. Before:

```ts
const [, row] = await prisma.$transaction([
  prisma.fcmDeviceToken.updateMany({
    where: { token, userId: { not: userId }, isActive: true },
    data: { isActive: false },
  }),
  prisma.fcmDeviceToken.upsert({
    where: { userId_token: { userId, token } },
    update: { ...saved, isActive: true },
    create: { userId, token, ...saved },
  }),
])
return row
```

After:

```ts
return prisma8Transaction(async tx => {
  await tx.orm.public.FcmDeviceToken
    .where({ token, isActive: true })
    .where(device => device.userId.neq(userId))
    .updateAndCount({ isActive: false })
  return tx.orm.public.FcmDeviceToken.upsert({
    conflictOn: ['userId', 'token'],
    update: { ...saved, isActive: true },
    create: { userId, token, ...saved },
  })
})
```

Its unit test fakes the client and checks what was asked
(`tests/api/v1-users-me-fcm-tokens-adev-1509.test.ts`):

```ts
vi.mock('@/lib/prisma8', async () => (await import('@/tests/helpers/fake-prisma8')).fakePrisma8Module())

prisma8.answer('FcmDeviceToken.updateAndCount', 1)
prisma8.answer('FcmDeviceToken.upsert', { id: 'f1' })
await POST(req('POST', { token }))
expect(prisma8.calls('FcmDeviceToken.updateAndCount')).toEqual([{
  where: [{ token, isActive: true }, { userId: { neq: 'u1' } }],
  args: [{ isActive: false }],
  inTransaction: true,
}])
```

Its real-database test checks what happened, reading the rows back with Prisma 7
(`tests/integration/postgres/prisma8-shared-pieces-adev-1722.test.ts`):

```ts
await registerFcmToken(first.id, { token, packageName: 'cc.astrid' })
await registerFcmToken(second.id, { token })
expect(await rowsFor(token)).toMatchObject([
  { userId: first.id, isActive: false }, { userId: second.id, isActive: true },
])
```

`lib/astrid-agent/post-chat-reply.ts` is the example for a handled duplicate and an included user.

## Steps

| # | Step | Waits on | Task |
|---|---|---|---|
| 1 | Run Prisma 8 beside Prisma 7, move one read, measure it, then go or stop | none | [ADEV-1720](https://astrid.cc/t/ADEV-1720) |
| 2 | Find queries that pass `undefined` as a filter, still on Prisma 7 | none | [ADEV-1721](https://astrid.cc/t/ADEV-1721) |
| 3 | Shared pieces: errors, ids, transactions, query types, test support, ratchet | 1 | [ADEV-1722](https://astrid.cc/t/ADEV-1722) |
| 4 | Move tasks and comments | 2, 3 | Comments: [ADEV-1723](https://astrid.cc/t/ADEV-1723). Reminders: [ADEV-1768](https://astrid.cc/t/ADEV-1768). Tasks, search and repeating tasks: [ADEV-1773](https://astrid.cc/t/ADEV-1773) |
| 5 | Move lists, projects and members: settings and views first | 2, 3 | [ADEV-1724](https://astrid.cc/t/ADEV-1724) |
| 5b | Everything that gives or ends access to a list or project, in one pull request | 2, 3 | [ADEV-1770](https://astrid.cc/t/ADEV-1770) |
| 5c | The list, project and invitation routes, and the remaining list reads | 2, 3 | [ADEV-1771](https://astrid.cc/t/ADEV-1771) |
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
