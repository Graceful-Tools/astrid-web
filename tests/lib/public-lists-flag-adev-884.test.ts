/**
 * ADEV-884: the `public_lists` flag. Off removes public lists for every user; a
 * missing row means ON, so deploying the key changes nothing until an admin flips it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const findMany = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prisma', () => ({ prisma: { featureFlag: { findMany }, user: { findUnique: vi.fn() } } }))

import { arePublicListsEnabled, getEffectiveFeatures, invalidateFeatureFlagCache } from '@/lib/feature-flags'

const flagRow = (over: Record<string, unknown>) => ({
  key: 'public_lists', enabled: true, rolloutMode: 'ALL', rolloutPercentage: 100,
  updatedAt: new Date(1), targets: [], ...over,
})

beforeEach(() => { invalidateFeatureFlagCache(); findMany.mockReset() })

describe('ADEV-884 public_lists flag', () => {
  it('is on when no row exists', async () => {
    findMany.mockResolvedValue([])
    expect((await getEffectiveFeatures('u1')).features.public_lists).toBe(true)
    expect(await arePublicListsEnabled('u1')).toBe(true)
  })

  it('is on when the row is ALL', async () => {
    findMany.mockResolvedValue([flagRow({})])
    expect(await arePublicListsEnabled('u1')).toBe(true)
  })

  it('is off for everyone when the row is OFF', async () => {
    findMany.mockResolvedValue([flagRow({ rolloutMode: 'OFF' })])
    expect(await arePublicListsEnabled('u1')).toBe(false)
    expect((await getEffectiveFeatures('u2')).features.public_lists).toBe(false)
  })

  it('is off when the row is disabled', async () => {
    findMany.mockResolvedValue([flagRow({ enabled: false })])
    expect(await arePublicListsEnabled('u1')).toBe(false)
  })

  it('does not turn the other keys on when their rows are missing', async () => {
    findMany.mockResolvedValue([])
    const { features } = await getEffectiveFeatures('u1')
    expect(features.google_tasks).toBe(false)
    expect(features.goal_signals).toBe(false)
  })

  it('fails open when the lookup throws', async () => {
    findMany.mockRejectedValue(new Error('db down'))
    expect(await arePublicListsEnabled('u1')).toBe(true)
  })
})
