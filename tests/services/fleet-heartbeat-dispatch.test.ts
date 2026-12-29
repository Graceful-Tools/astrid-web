/**
 * ADEV-676: the waiting-settle cron starts fleet-heartbeat.yml once an hour, because GitHub
 * throttles the workflow's own schedule.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ request: vi.fn(), installationRequest: vi.fn(), configured: vi.fn(() => true) }))
vi.mock('@/lib/github/app', () => ({
  githubAppConfigured: m.configured,
  getGitHubApp: () => ({
    octokit: { request: m.installationRequest },
    getInstallationOctokit: async () => ({ request: m.request }),
  }),
}))

import { dispatchFleetHeartbeat, dispatchLandingWatch, isDispatchTick, isLandingWatchTick } from '@/services/fleet-heartbeat-dispatch.service'

/** A time at `minute` past some hour, derived from now (only the minute matters). */
const at = (minute: number) => { const date = new Date(); date.setUTCMinutes(minute, 12, 0); return date }

describe('fleet heartbeat dispatch (ADEV-676)', () => {
  beforeEach(() => {
    vi.stubEnv('ASTRID_FLEET_HEARTBEAT_REPOSITORY', 'Graceful-Tools/astrid-web')
    m.installationRequest.mockResolvedValue({ data: { id: 7 } })
    m.request.mockResolvedValue({})
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })

  it('picks exactly one five-minute cron tick an hour', () => {
    const ticks = Array.from({ length: 12 }, (_, i) => i * 5).filter(minute => isDispatchTick(at(minute)))
    expect(ticks).toEqual([40])
  })

  it('sends the repository_dispatch on the hour\'s tick, with no payload', async () => {
    expect(await dispatchFleetHeartbeat(at(41))).toBe('sent')
    expect(m.request).toHaveBeenCalledWith('POST /repos/{owner}/{repo}/dispatches', {
      owner: 'Graceful-Tools', repo: 'astrid-web', event_type: 'fleet-heartbeat',
    })
  })

  it('sends nothing on the other ticks', async () => {
    expect(await dispatchFleetHeartbeat(at(35))).toBe('not-this-tick')
    expect(m.request).not.toHaveBeenCalled()
  })

  it('ADEV-1501: starts the landing watch every ten minutes', async () => {
    const ticks = Array.from({ length: 12 }, (_, i) => i * 5).filter(minute => isLandingWatchTick(at(minute)))
    expect(ticks).toEqual([0, 10, 20, 30, 40, 50])
    expect(await dispatchLandingWatch(at(11))).toBe('sent')
    expect(m.request).toHaveBeenCalledWith('POST /repos/{owner}/{repo}/dispatches', {
      owner: 'Graceful-Tools', repo: 'astrid-web', event_type: 'landing-watch',
    })
    m.request.mockClear()
    expect(await dispatchLandingWatch(at(16))).toBe('not-this-tick')
    expect(m.request).not.toHaveBeenCalled()
  })

  it('is off without a valid repository or a configured GitHub App', async () => {
    vi.stubEnv('ASTRID_FLEET_HEARTBEAT_REPOSITORY', '')
    expect(await dispatchFleetHeartbeat(at(40))).toBe('off')
    vi.stubEnv('ASTRID_FLEET_HEARTBEAT_REPOSITORY', 'not a repo')
    expect(await dispatchFleetHeartbeat(at(40))).toBe('off')
    vi.stubEnv('ASTRID_FLEET_HEARTBEAT_REPOSITORY', 'Graceful-Tools/astrid-web')
    m.configured.mockReturnValueOnce(false)
    expect(await dispatchFleetHeartbeat(at(40))).toBe('off')
    expect(m.request).not.toHaveBeenCalled()
  })
})
