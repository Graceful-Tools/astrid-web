/**
 * ADEV-1088: client code reads its token numbers from tokens.client.json, a subset of core's
 * tokens.resolved.json. A JSON module ships whole, so the full file put every theme's colours in
 * every route's first load and took the list routes past the initial-JS ceiling.
 */
import { describe, expect, it } from 'vitest'

import client from '@/packages/astrid-design/tokens.client.json'
import resolved from '@/packages/astrid-design/tokens.resolved.json'

describe('client design tokens (ADEV-1088)', () => {
  it('matches the vendored tokens, group for group', () => {
    for (const [group, values] of Object.entries(client)) {
      expect(values, `${group}: run node scripts/gen-client-tokens.mjs`).toEqual(resolved[group as keyof typeof resolved])
    }
  })

  it('carries no theme colours', () => {
    expect(Object.keys(client)).toEqual(['gesture', 'layout', 'motion', 'size', 'state', 'timing'])
  })
})
