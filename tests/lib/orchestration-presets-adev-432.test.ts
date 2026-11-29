/**
 * ADEV-432 — autonomy presets over the nine per-action settings. A preset is derived from the
 * nine values and writes them through the existing override shape; no new field is stored.
 */
import { describe, it, expect } from 'vitest'
import {
  AUTONOMY_FIELDS,
  AUTONOMY_PRESETS,
  autonomyFor,
  autonomyPresetOf,
  defaultOrchestrationPolicy,
  resolvePolicy,
  withAutonomy,
  withAutonomyPreset,
  type PolicyOverride,
} from '@/lib/orchestration-policy'

const nine = (override: PolicyOverride | null) =>
  Object.fromEntries(AUTONOMY_FIELDS.map(field => [field, autonomyFor(resolvePolicy(override, null), field)]))

describe('autonomy presets (ADEV-432)', () => {
  it('the default policy is "A person does it"', () => {
    expect(autonomyPresetOf(defaultOrchestrationPolicy())).toBe('person')
  })

  it('Ask first sets every action to ask', () => {
    const values = Object.values(nine(withAutonomyPreset(null, 'ask')))
    expect(values).toHaveLength(9)
    expect(new Set(values)).toEqual(new Set(['ask']))
  })

  it('On their own allows everything except destructive migrations and spending money', () => {
    const values = nine(withAutonomyPreset(null, 'own'))
    expect(values.migrateDestructive).toBe('never')
    expect(values.spend).toBe('never')
    for (const field of AUTONOMY_FIELDS.filter(f => f !== 'migrateDestructive' && f !== 'spend')) {
      expect(values[field]).toBe('allowed')
    }
  })

  it('each preset reads back as itself', () => {
    for (const preset of AUTONOMY_PRESETS) {
      expect(autonomyPresetOf(resolvePolicy(withAutonomyPreset(null, preset), null))).toBe(preset)
    }
  })

  it('editing one of the nine switches to Custom', () => {
    for (const preset of AUTONOMY_PRESETS) {
      const edited = withAutonomy(withAutonomyPreset(null, preset), 'merge', preset === 'ask' ? 'never' : 'ask')
      expect(autonomyPresetOf(resolvePolicy(edited, null))).toBe('custom')
    }
  })

  it('stores nothing but the existing autonomy keys', () => {
    expect(Object.keys(withAutonomyPreset(null, 'own') ?? {})).toEqual(['autonomy'])
  })
})
