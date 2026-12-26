import { describe, it, expect } from 'vitest'
import { markerLanding } from '@/scripts/lib/marker-landing'

describe('ADEV-875: a marker sha that never reached main', () => {
  const merged = [
    { number: 1331, headRefName: 'agent/claude-code/ADEV-838-leftovers', headRefOid: 'a'.repeat(40), mergeCommit: 'b'.repeat(40) },
    { number: 9, headRefName: 'agent/claude-code/ADEV-9', headRefOid: 'c'.repeat(40), mergeCommit: 'd'.repeat(40) },
  ]
  const onMain = (sha: string) => sha === 'b'.repeat(40) || sha === 'a'.repeat(40)
  // The marker is a re-merge of main, which adds nothing (ADEV-1273 covers one that adds changes).
  const landing = (sha: string, identifier: string, contains: (commit: string) => boolean) =>
    markerLanding({ sha, identifier, openPrs: [], mergedPrs: merged, contains, addsNothing: () => true })

  it('keeps a marker that is already on main', () => {
    expect(landing('e'.repeat(40), 'ADEV-838', () => true)).toEqual({ state: 'landed', sha: 'e'.repeat(40) })
  })

  it('uses the merge commit of the merged PR when the marker is not on main', () => {
    expect(landing('5'.repeat(40), 'ADEV-838', onMain)).toEqual({ state: 'landed', sha: 'b'.repeat(40) })
  })

  it('does not match ADEV-83 to ADEV-838, and ignores a PR whose head is not on main', () => {
    expect(landing('5'.repeat(40), 'ADEV-83', onMain)).toEqual({ state: 'waiting' })
    expect(landing('5'.repeat(40), 'ADEV-9', onMain)).toEqual({ state: 'waiting' })
  })
})
