/**
 * ADEV-774 — an agent checks for an open twin before filing a found issue.
 * ADEV-767 and ADEV-769 were the same fix, filed minutes apart by two sessions.
 */
import { describe, it, expect } from 'vitest'
import { findOpenTwins } from '@/scripts/lib/find-open-twin'

const NOW = Date.parse('2026-12-10T05:00:00Z')
const task = (identifier: string, title: string, createdAt: string, completed = false) => ({
  id: identifier,
  identifier,
  title,
  createdAt,
  completed,
})

describe('ADEV-774 findOpenTwins', () => {
  const tasks = [
    task('ADEV-767', 'Re-vendor astrid-design: consumer pins check red on core main', '2026-12-10T03:00:00Z'),
    task('ADEV-500', 'Consumer pins check red on core main', '2026-12-01T03:00:00Z'),
    task('ADEV-600', 'Unrelated onboarding copy', '2026-12-10T03:30:00Z'),
    task('ADEV-601', 'Consumer pins red', '2026-12-10T03:30:00Z', true),
  ]

  it('matches an open task created in the last 24h that shares the words', () => {
    const twins = findOpenTwins(tasks, 'consumer pins check red core main', { now: NOW })
    expect(twins.map(t => t.identifier)).toEqual(['ADEV-767'])
  })

  it('ignores old, completed and unrelated tasks', () => {
    expect(findOpenTwins(tasks, 'onboarding copy', { now: NOW }).map(t => t.identifier)).toEqual(['ADEV-600'])
    expect(findOpenTwins(tasks, 'zebra giraffe', { now: NOW })).toEqual([])
  })

  it('matches on a file path in the hint', () => {
    const withPath = [task('ADEV-9', 'Fix lib/list-permissions.ts owner check', '2026-12-10T04:00:00Z')]
    expect(findOpenTwins(withPath, 'lib/list-permissions.ts', { now: NOW })).toHaveLength(1)
  })
})
