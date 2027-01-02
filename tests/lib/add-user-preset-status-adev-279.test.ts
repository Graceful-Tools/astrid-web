/**
 * ADEV-279: the server offers the Pending results preset only while goal signals are on for the
 * board's project (its owner), and adding Testing never depends on the gate. Nothing else adds the
 * column: this is the one path, and a person takes it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const canUseGoalSignals = vi.hoisted(() => vi.fn())
vi.mock('@/lib/goal-signals', () => ({ canUseGoalSignals }))

import { addUserPresetStatus } from '@/lib/projects-service'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

beforeEach(() => {
  vi.resetAllMocks()
  prisma8.reset()
  prisma8.answer('Project.first', { customStates: [], ownerId: 'owner' })
  prisma8.answer('Project.updateAndCount', 1)
})

describe('addUserPresetStatus (ADEV-279)', () => {
  it('refuses Pending results while goal signals are off for the board’s project', async () => {
    canUseGoalSignals.mockResolvedValue(false)
    const out = await addUserPresetStatus('someone', 'results', 'p1')
    expect(out).toMatchObject({ error: expect.any(String) })
    expect(canUseGoalSignals).toHaveBeenCalledWith('owner')
    expect(prisma8.calls('Project.updateAndCount')).toEqual([])
  })

  it('adds Pending results with its fixed role while the gate is on', async () => {
    canUseGoalSignals.mockResolvedValue(true)
    const out = await addUserPresetStatus('someone', 'results', 'p1')
    expect(out).toMatchObject({ state: { role: 'results', name: 'Pending results' } })
    expect(prisma8.calls('Project.updateAndCount')).toHaveLength(1)
  })

  it('adds Testing whatever the gate says', async () => {
    canUseGoalSignals.mockResolvedValue(false)
    const out = await addUserPresetStatus('someone', 'testing', 'p1')
    expect(out).toMatchObject({ state: { role: 'testing' } })
  })
})
