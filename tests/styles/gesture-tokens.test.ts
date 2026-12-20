/**
 * ADEV-1017: the gesture thresholds come from core's interaction spec, pinned in
 * packages/astrid-design, not from literals in a hook.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import tokens from '@/packages/astrid-design/tokens.resolved.json'
import { GESTURE } from '@/lib/design/gesture-tokens'

describe('gesture tokens (ADEV-1017)', () => {
  it('exposes every core gesture.* token, and no more', () => {
    expect(Object.values(GESTURE).sort()).toEqual(Object.values(tokens.gesture).sort())
  })

  it('reads the spec: 80pt swipe commit, 20pt edge zone', () => {
    expect(GESTURE.swipeCommitDistance).toBe(80)
    expect(GESTURE.edgeZone).toBe(20)
  })

  it('every motion token has a CSS duration variable', () => {
    const css = readFileSync('packages/astrid-design/astrid-tokens.css', 'utf8')
    for (const name of Object.keys(tokens.motion)) expect(css).toContain(`--astrid-motion-${name}-duration`)
  })
})
