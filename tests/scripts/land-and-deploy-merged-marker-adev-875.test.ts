import { describe, it, expect } from 'vitest'
import { markerShaOnMain } from '@/scripts/lib/land-and-deploy'

describe('ADEV-875: a marker sha that never reached main', () => {
  const merged = [
    { headRefName: 'agent/claude-code/ADEV-838-leftovers', headRefOid: 'a'.repeat(40), mergeCommit: 'b'.repeat(40) },
    { headRefName: 'agent/claude-code/ADEV-9', headRefOid: 'c'.repeat(40), mergeCommit: 'd'.repeat(40) },
  ]
  const onMain = (sha: string) => sha === 'b'.repeat(40) || sha === 'a'.repeat(40)

  it('keeps a marker that is already on main', () => {
    expect(markerShaOnMain({ sha: 'e'.repeat(40), identifier: 'ADEV-838', mergedPrs: merged, contains: () => true })).toBe('e'.repeat(40))
  })

  it('uses the merge commit of the merged PR when the marker is not on main', () => {
    const sha = markerShaOnMain({ sha: '5'.repeat(40), identifier: 'ADEV-838', mergedPrs: merged, contains: c => onMain(c) })
    expect(sha).toBe('b'.repeat(40))
  })

  it('does not match ADEV-83 to ADEV-838, and ignores a PR whose head is not on main', () => {
    expect(markerShaOnMain({ sha: '5'.repeat(40), identifier: 'ADEV-83', mergedPrs: merged, contains: onMain })).toBe('5'.repeat(40))
    expect(markerShaOnMain({ sha: '5'.repeat(40), identifier: 'ADEV-9', mergedPrs: merged, contains: onMain })).toBe('5'.repeat(40))
  })
})
