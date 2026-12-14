/**
 * ADEV-918: cloud workers run the bundle check and fix e2e specs for removed UI before handoff.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'

describe('cloud gate for UI changes (ADEV-918)', () => {
  it.each(['.github/agent-run-prompt.md', 'docs/FIXALL_WEB.md'])('%s carries the rule', file => {
    const text = readFileSync(file, 'utf8')
    expect(text).toMatch(/ADEV-918/)
    expect(text).toMatch(/npm run build:next && npm run check:bundle/)
    expect(text).toMatch(/grep `e2e\/`/)
  })
})
