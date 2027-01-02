/**
 * Task 315949e1 — the task cost ledger, phase 0.
 *
 * The spec's bet is that a cost feature is only worth building if the actuals
 * arrive automatically and the sum is believable. So these tests are mostly
 * about refusing to write anything that would make the sum a lie: no NaN, no
 * floats, no double-counted retries.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { recordTaskCost, getTaskActualCostMicrocents } from '@/lib/task-cost-events'
import { duplicateError, prisma8 } from '@/tests/helpers/fake-prisma8'

const created = () => prisma8.calls('TaskCostEvent.create')
const failCreate = (error: Error) => prisma8.answer('TaskCostEvent.create', () => { throw error })

const valid = {
  taskId: 'task-1',
  provider: 'anthropic',
  model: 'claude-opus-5',
  inputTokens: 1000,
  outputTokens: 500,
  costMicrocents: 42,
}

beforeEach(() => {
  prisma8.reset()
  prisma8.answer('TaskCostEvent.create', { id: 'evt-1', ...valid })
})

describe('recordTaskCost (task 315949e1)', () => {
  it('writes a well-formed event', async () => {
    const result = await recordTaskCost(valid)

    expect(result).toMatchObject({ ok: true, duplicate: false })
    expect(created()).toHaveLength(1)
  })

  it('requires provider and model', async () => {
    expect(await recordTaskCost({ ...valid, provider: '' })).toMatchObject({ ok: false, status: 400 })
    expect(await recordTaskCost({ ...valid, model: undefined })).toMatchObject({ ok: false, status: 400 })
    expect(created()).toEqual([])
  })

  it('rejects token counts that are not non-negative integers', async () => {
    // Coercing these would put NaN or nonsense in a table whose entire value is
    // that its sum is believable.
    for (const bad of [NaN, -1, 1.5, '1000', null, undefined]) {
      expect(await recordTaskCost({ ...valid, inputTokens: bad })).toMatchObject({ ok: false, status: 400 })
      expect(await recordTaskCost({ ...valid, outputTokens: bad })).toMatchObject({ ok: false, status: 400 })
    }
    expect(created()).toEqual([])
  })

  it('rejects a fractional costMicrocents', async () => {
    // Money here is whole cents; a float would make sums drift.
    expect(await recordTaskCost({ ...valid, costMicrocents: 4.2 })).toMatchObject({ ok: false, status: 400 })
  })

  it('ACCEPTS a negative costMicrocents', async () => {
    // That is how a compensating event corrects a wrong price without mutating
    // history. The ledger is append-only.
    const result = await recordTaskCost({ ...valid, costMicrocents: -42 })

    expect(result.ok).toBe(true)
  })

  it('accepts a zero-cost event', async () => {
    // A cached or free call still happened and is worth metering.
    expect((await recordTaskCost({ ...valid, costMicrocents: 0, inputTokens: 0, outputTokens: 0 })).ok).toBe(true)
  })

  it('trims provider and model before storing', async () => {
    await recordTaskCost({ ...valid, provider: '  anthropic  ', model: '  claude-opus-5  ' })

    expect(created()[0].args[0]).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5' })
  })

  describe('idempotency', () => {
    it('returns the existing event when a report is retried', async () => {
      failCreate(duplicateError())
      prisma8.answer('TaskCostEvent.first', { id: 'evt-first' })

      const result = await recordTaskCost({ ...valid, externalId: 'run-123' })

      expect(result).toMatchObject({ ok: true, duplicate: true })
      expect(result.ok === true && result.event.id).toBe('evt-first')
    })

    it('looks the duplicate up scoped to the task, not globally', async () => {
      // Two different tasks may legitimately be reported under the same run id.
      failCreate(duplicateError())
      prisma8.answer('TaskCostEvent.first', { id: 'evt-first' })

      await recordTaskCost({ ...valid, externalId: 'run-123' })

      expect(prisma8.calls('TaskCostEvent.first')[0].where).toEqual([{ taskId: 'task-1', externalId: 'run-123' }])
    })

    it('does not swallow a constraint error when no externalId was supplied', async () => {
      // A reporter that sends no idempotency key has not asked for one, so a
      // duplicate here means something else went wrong and must surface.
      failCreate(duplicateError())

      await expect(recordTaskCost(valid)).rejects.toThrow()
    })

    it('does not swallow other Prisma errors', async () => {
      // 23503 is a foreign key violation: the task is gone.
      failCreate(Object.assign(new Error('nope'), { name: 'SqlQueryError', sqlState: '23503' }))

      await expect(recordTaskCost({ ...valid, externalId: 'run-123' })).rejects.toThrow('nope')
    })
  })
})

describe('getTaskActualCostMicrocents (task 315949e1)', () => {
  it('sums the ledger', async () => {
    prisma8.answer('TaskCostEvent.aggregate', { total: 137 })

    expect(await getTaskActualCostMicrocents('task-1')).toBe(137)
  })

  it('reports zero for a task with no events', async () => {
    prisma8.answer('TaskCostEvent.aggregate', { total: null })

    expect(await getTaskActualCostMicrocents('task-1')).toBe(0)
  })
})

describe("Jon's two phase-1 storage decisions (task 315949e1)", () => {
  // Both are storage-SHAPE decisions, which is why they blocked phase 1:
  // changing the unit or splitting a column after real rows exist means a
  // migration plus a backfill of numbers nobody can reconstruct.

  it('stores cache reads and cache writes as their own counts', async () => {
    // "Store them separately." Cache reads bill at roughly a tenth of ordinary
    // input and cache writes at a premium above it, so folding either into
    // inputTokens would misprice exactly the long, heavily-cached agent runs
    // this feature exists to measure.
    await recordTaskCost({
      ...valid,
      inputTokens: 100,
      cacheReadTokens: 9000,
      cacheWriteTokens: 500,
    })

    expect(created()[0].args[0]).toMatchObject({ inputTokens: 100, cacheReadTokens: 9000, cacheWriteTokens: 500 })
  })

  it('treats absent cache counts as a real zero, not missing data', async () => {
    // A provider that reports no cache usage has told us something true.
    await recordTaskCost({ ...valid })

    expect(created()[0].args[0]).toMatchObject({ cacheReadTokens: 0, cacheWriteTokens: 0 })
  })

  it('rejects a malformed cache count rather than coercing it', async () => {
    expect(await recordTaskCost({ ...valid, cacheReadTokens: -1 })).toMatchObject({ ok: false, status: 400 })
    expect(await recordTaskCost({ ...valid, cacheWriteTokens: 1.5 })).toMatchObject({ ok: false, status: 400 })
  })

  it('keeps a sub-cent cost, which is what the unit change was for', async () => {
    // At current model prices a single call routinely costs a fraction of a
    // cent. In cents this row would have rounded to zero and the ledger would
    // have recorded that the work was free.
    await recordTaskCost({ ...valid, costMicrocents: 3_000 }) // $0.00003

    expect(created()[0].args[0]).toMatchObject({ costMicrocents: 3_000 })
  })
})
