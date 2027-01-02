/**
 * The one way to fake the Prisma 8 client in a unit test (ADEV-1722).
 *
 *   vi.mock('@/lib/prisma8', async () => (await import('@/tests/helpers/fake-prisma8')).fakePrisma8Module())
 *   import { prisma8 } from '@/tests/helpers/fake-prisma8'
 *
 *   beforeEach(() => prisma8.reset())
 *   prisma8.answer('FcmDeviceToken.upsert', { id: 'f1' })
 *   …
 *   expect(prisma8.calls('FcmDeviceToken.upsert')[0]).toMatchObject({ args: [{ … }], inTransaction: true })
 *
 * A query records what it asked and gets the answer the test gave. One the test did not expect
 * fails, naming itself. Nothing is filtered, sorted or rolled back: whether a query is *right* is a
 * question for tests/integration/postgres, which every moved query needs as well.
 */

/** What a query asked. A condition written as a callback is recorded as `{ userId: { neq: 'u1' } }`. */
export interface FakeQuery {
  where: unknown[]
  select?: string[]
  include?: Record<string, FakeQuery>
  orderBy?: unknown[]
  limit?: number
  offset?: number
  groupBy?: string[]
  lock?: 'forUpdate' | 'forNoKeyUpdate'
}

export interface FakeCall extends FakeQuery {
  args: unknown[]
  inTransaction: boolean
}

type Answer = (call: FakeCall) => unknown

const TERMINALS = [
  'first', 'firstOrThrow', 'all', 'aggregate',
  'create', 'createAll', 'createAndCount', 'upsert',
  'updateFirst', 'updateAll', 'updateAndCount',
  'deleteFirst', 'deleteAll', 'deleteAndCount',
]

/**
 * The only answers a test need not give. Every list response reads the caller's own sort and filters
 * (lib/list-view-preferences.ts), and someone who saved none follows the list's default view.
 */
const NOTHING_SAVED = new Map<string, Answer>([
  ['UserListViewPreference.all', () => []],
  ['UserListViewPreference.first', () => null],
])

interface FakeState {
  answers: Map<string, Answer>
  made: Array<{ name: string; call: FakeCall }>
}

/** Global, because after `vi.resetModules()` the mocked client and the test hold two copies of this file. */
const shared = globalThis as { fakePrisma8State?: FakeState }
const { answers, made }: FakeState = (shared.fakePrisma8State ??= { answers: new Map(), made: [] })

/** Stands in for a row in a callback: `row.userId.neq('u1')` gives `{ userId: { neq: 'u1' } }`. */
const row = new Proxy({}, {
  get: (_, field: string) => new Proxy({}, {
    get: (_, operator: string) => (...values: unknown[]) => ({ [field]: { [operator]: values.length ? evaluate(values[0]) : true } }),
  }),
})

/** `and`, `or` and `not`, which refuse a condition from a fake row: `or(a, b)` is recorded as `{ or: [a, b] }`. */
export const fakeOrmClientModule = () => ({
  and: (...conditions: unknown[]) => ({ and: conditions }),
  or: (...conditions: unknown[]) => ({ or: conditions }),
  not: (condition: unknown) => ({ not: condition }),
})

/** The second argument of a condition callback. Raw SQL is recorded as its text and its values. */
const { and, or } = fakeOrmClientModule()
const tools = {
  fns: {
    and,
    or,
    raw: (text: readonly string[], ...values: unknown[]) => ({ returns: () => ({ raw: text.join('?'), values: values.map(String) }) }),
  },
}

function evaluate(condition: unknown): unknown {
  return typeof condition === 'function' ? condition(row, tools) : condition
}

/** `run` is absent for the query inside an `include`, which has nothing to run. */
function collection(query: FakeQuery, run?: (method: string, args: unknown[], query: FakeQuery) => Promise<unknown>) {
  const next = (change: Partial<FakeQuery>) => collection({ ...query, ...change }, run)
  const self: Record<string, unknown> = {
    query,
    where: (condition: unknown) => next({ where: [...query.where, evaluate(condition)] }),
    select: (...select: string[]) => next({ select }),
    include: (relation: string, refine: (rows: unknown) => unknown = rows => rows) => {
      const { query: inner } = refine(collection({ where: [] })) as { query: FakeQuery }
      return next({ include: { ...query.include, [relation]: inner } })
    },
    orderBy: (order: unknown) => next({ orderBy: [order].flat().map(evaluate) }),
    limit: (limit: number) => next({ limit }),
    offset: (offset: number) => next({ offset }),
    groupBy: (...groupBy: string[]) => next({ groupBy }),
    forUpdate: () => next({ lock: 'forUpdate' }),
    forNoKeyUpdate: () => next({ lock: 'forNoKeyUpdate' }),
    fragment: (body: unknown) => body,
    with: (fragment: (rows: unknown) => unknown) => fragment(self) || self,
  }
  // Inside an `include`, `count()` reads how many there are instead of the rows.
  if (!run) self.count = () => self
  if (run) for (const method of TERMINALS) self[method] = (...args: unknown[]) => run(method, args, query)
  return self
}

function client(inTransaction: boolean) {
  const models = new Proxy({}, {
    get: (_, model: string) => collection({ where: [] }, async (method, args, query) => {
      const name = `${model}.${method}`
      const call = { ...query, args, inTransaction }
      made.push({ name, call })
      const answer = answers.get(name) ?? NOTHING_SAVED.get(name)
      if (!answer) throw new Error(`The test gave no answer for ${name}: prisma8.answer('${name}', …)`)
      return answer(call)
    }),
  })
  return {
    orm: { public: models },
    transaction: async (run: (tx: unknown) => unknown) => run(client(true)),
  }
}

export const prisma8 = {
  /** What a query such as `Task.first` gives: a value, or a function of the call. Throw in it to fail. */
  answer(name: string, value: Answer | object | string | number | boolean | null | undefined) {
    answers.set(name, typeof value === 'function' ? (value as Answer) : () => value)
  },
  /** Every call to that query so far, oldest first. */
  calls: (name: string): FakeCall[] => made.filter(entry => entry.name === name).map(entry => entry.call),
  reset() {
    answers.clear()
    made.length = 0
  },
}

export const fakePrisma8Module = () => ({ getPrisma8: async () => client(false), TRANSACTION_TIMEOUT_MS: 10_000 })

/** A duplicate as Prisma 8 reports it, for an answer that fails. */
export const duplicateError = () =>
  Object.assign(new Error('duplicate key value violates unique constraint'), { name: 'SqlQueryError', sqlState: '23505' })
