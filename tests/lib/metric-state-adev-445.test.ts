/**
 * ADEV-445: a metric source may answer a state (ok / breached) instead of a number. A guardrail
 * reading a state needs no limit and breached is a violation; a goal shows the state read-only;
 * a numeric-only source behaves exactly as before.
 */
import { describe, it, expect } from 'vitest'
import {
  metricCheckViolation,
  parseGoalsAndGuardrails,
  withMeasurement,
  withState,
  type MetricGuardrailCheck,
  type ProjectGoal,
} from '@/lib/goals-guardrails'
import { queryMetricSource, type MetricSourceTarget } from '@/lib/goal-signals-metric-source'
import { compareVerification } from '@/lib/task-experiment'

const NOW = new Date('2026-11-29T17:00:00Z')
const AT = '2026-11-29T16:00:00.000Z'
const target: MetricSourceTarget = { baseUrl: 'https://metrics.example.com', credential: null, userSuppliedUrl: false }
const reply = (metrics: unknown[]) =>
  (async () => new Response(JSON.stringify({ metrics }), { status: 200 })) as unknown as typeof fetch
const read = (metric: Record<string, unknown>) =>
  queryMetricSource(target, [{ key: 'k' }], { now: () => NOW, fetchImpl: reply([{ key: 'k', status: 'ok', at: AT, ...metric }]) })
const source = { connectorId: 'c1', metricKey: 'k' }

describe('the metric-source reader accepts a state (ADEV-445)', () => {
  it('reads state ok and breached with no value', async () => {
    for (const state of ['ok', 'breached'] as const) {
      const result = await read({ state })
      expect(result).toEqual({ ok: true, readings: [{ key: 'k', status: 'ok', state, at: AT }] })
    }
  })

  it('drops an ok reading with neither a number nor a known state', async () => {
    expect(await read({ state: 'maybe' })).toEqual({ ok: true, readings: [] })
    expect(await read({})).toEqual({ ok: true, readings: [] })
  })

  it('keeps a numeric-only source working, and lets the number win over a state', async () => {
    expect(await read({ value: 6.1 })).toEqual({ ok: true, readings: [{ key: 'k', status: 'ok', value: 6.1, at: AT }] })
    expect(await read({ value: 6.1, state: 'breached' })).toEqual({ ok: true, readings: [{ key: 'k', status: 'ok', value: 6.1, at: AT }] })
  })
})

describe('a guardrail that reads a state (ADEV-445)', () => {
  const stateCheck = (over: Partial<MetricGuardrailCheck> = {}): MetricGuardrailCheck => ({
    type: 'metric',
    source,
    state: 'ok',
    measuredAt: AT,
    ...over,
  })

  it('needs no limit: breached is a violation and ok is not', () => {
    expect(metricCheckViolation(stateCheck({ state: 'breached' }), NOW)).toMatch(/breached/)
    expect(metricCheckViolation(stateCheck({ state: 'ok' }), NOW)).toBeNull()
  })

  it('reads a stale state as unknown, never passing', () => {
    expect(metricCheckViolation(stateCheck({ measuredAt: '2026-11-01T00:00:00Z' }), NOW)).toMatch(/stale/)
  })

  it('has no limit and no reading yet: unknown, never passing', () => {
    expect(metricCheckViolation({ type: 'metric', source }, NOW)).toMatch(/no reading/)
    expect(metricCheckViolation({ type: 'metric', source, current: 3, measuredAt: AT }, NOW)).toMatch(/no limit/)
  })

  it('parses without op and threshold, but refuses half a limit or an unknown state', () => {
    const rail = (check: unknown) => ({ id: 'r1', statement: 'Up', kind: 'enforced', check })
    const parsed = parseGoalsAndGuardrails({ goals: [], guardrails: [rail({ type: 'metric', source, state: 'breached', measuredAt: AT })] })
    expect(parsed.ok && parsed.value.guardrails[0].check).toEqual({ type: 'metric', source, state: 'breached', measuredAt: AT })
    expect(parseGoalsAndGuardrails({ goals: [], guardrails: [rail({ type: 'metric', source, op: '<=' })] }).ok).toBe(false)
    expect(parseGoalsAndGuardrails({ goals: [], guardrails: [rail({ type: 'metric', source, state: 'degraded' })] }).ok).toBe(false)
  })

  it('keeps a numeric guardrail exactly as before', () => {
    const numeric: MetricGuardrailCheck = { type: 'metric', source, op: '<=', threshold: 2, current: 3, measuredAt: AT }
    expect(metricCheckViolation(numeric, NOW)).toMatch(/needs it <= 2/)
    expect(metricCheckViolation({ ...numeric, current: 1 }, NOW)).toBeNull()
  })

  it('fails a verification when the state is breached since the deploy, and holds on ok', () => {
    const stated = (state: 'ok' | 'breached') => ({
      goals: [],
      guardrails: [{ id: 'r1', statement: 'Up', kind: 'enforced' as const, check: stateCheck({ state }) }],
    })
    const baseline = { at: '2026-11-29T12:00:00.000Z', goals: [], guardrails: [] }
    const bad = compareVerification(baseline, stated('breached'), NOW)
    expect(bad.verdict).toBe('regressing')
    expect(bad.findings[0]).toMatchObject({ id: 'r1', outcome: 'breached' })
    expect(compareVerification(baseline, stated('ok'), NOW).verdict).toBe('improving')
  })
})

describe('a goal shows the state read-only (ADEV-445)', () => {
  const goal: ProjectGoal = { id: 'g1', statement: 'Stay healthy', metric: { direction: 'up', source, current: 4, measuredAt: '2026-11-28T00:00:00Z' } }

  it('records the state, replaces the number and keeps it in history', () => {
    const next = withState(goal, 'breached', 'push', new Date(AT), undefined, { source: 'push' })
    expect(next.current).toBe('breached')
    expect(next.metric).toEqual({ direction: 'up', source, state: 'breached', measuredAt: AT })
    expect(next.history).toEqual([{ value: 'breached', by: 'push', at: AT, source: 'push' }])
  })

  it('lets a later number replace the state', () => {
    const stated = withState(goal, 'ok', 'push', new Date('2026-11-29T10:00:00Z'))
    const numeric = withMeasurement(stated, '7', 'push', new Date(AT), undefined, { num: 7, source: 'push' })
    expect(numeric.metric?.state).toBeUndefined()
    expect(numeric.metric?.current).toBe(7)
  })

  it('leaves a goal with no metric block alone', () => {
    const prose: ProjectGoal = { id: 'g2', statement: 'Grow' }
    expect(withState(prose, 'ok', 'u', NOW)).toBe(prose)
  })

  it('round-trips the state through the parser', () => {
    const next = withState(goal, 'ok', 'push', new Date(AT))
    const parsed = parseGoalsAndGuardrails({ goals: [next], guardrails: [] })
    expect(parsed.ok && parsed.value.goals[0].metric?.state).toBe('ok')
  })
})
