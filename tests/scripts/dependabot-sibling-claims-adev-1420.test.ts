/**
 * ADEV-1420: a cloud worker's token pushes to astrid-web and astrid-core only, so a Dependabot
 * fix task for any other repo is not its work: not to claim, not to be woken for, not to be read.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { claimNextReady, skipForThisRun, type ClaimCandidate } from '@/scripts/lib/claim-next'
import { dependabotTaskTitle } from '@/scripts/lib/dependabot-landing'
import { FLEET_WORKERS, eligibleReady } from '@/scripts/lib/fleet-heartbeat'
import { CLOUD_CAPABILITIES, missingCapabilities, normalizeCapabilities, parseTaskNeeds } from '@/lib/task-needs'

const titled = (repo: string, number: number): ClaimCandidate => ({
  id: repo,
  title: dependabotTaskTitle(`Graceful-Tools/${repo}`, { number, title: 'Bump thing from 1.0.0 to 1.1.0' }),
})
const QUEUE = [titled('astrid-windows', 151), titled('astrid-ios', 7), titled('astrid-web', 12), titled('astrid-core', 9)]

/** Every task a run would take, one claim after another. */
async function takenBy(run: { ephemeral: boolean; noCore?: boolean }): Promise<string[]> {
  const taken: string[] = []
  await claimNextReady({
    initial: QUEUE,
    refresh: async () => [],
    skip: skipForThisRun({ noCore: false, ...run, comments: async () => [] }),
    // A conflict moves the walk on, so one walk lists everything this run would try.
    claim: async task => { taken.push(task.id); return 'conflict' },
  })
  return taken
}

describe('ADEV-1420: Dependabot tasks for repos the cloud cannot push to', () => {
  afterEach(() => vi.useRealTimers())

  it('a cloud claim skips astrid-windows and astrid-ios, and takes astrid-web and astrid-core', async () => {
    expect(await takenBy({ ephemeral: true })).toEqual(['astrid-web', 'astrid-core'])
  })

  it('a local claim takes all of them', async () => {
    expect(await takenBy({ ephemeral: false })).toEqual(['astrid-windows', 'astrid-ios', 'astrid-web', 'astrid-core'])
  })

  it('a cloud run without core access still skips the core one', async () => {
    expect(await takenBy({ ephemeral: true, noCore: true })).toEqual(['astrid-web'])
  })

  const within = (capabilities: readonly string[]) => QUEUE
    .filter(task => missingCapabilities(parseTaskNeeds(task), normalizeCapabilities(capabilities)).length === 0)
    .map(task => task.id)

  it('the queue and wake rule agrees with the cloud claim', () => {
    expect(within(CLOUD_CAPABILITIES)).toEqual(['astrid-web', 'astrid-core'])
  })

  it('a device that names its hardware is still offered them', () => {
    for (const hardware of ['mac', 'xcode', 'windows', 'android']) {
      expect(within([hardware, 'node', 'cargo'])).toHaveLength(QUEUE.length)
    }
  })

  it('such a task waiting does not read as a stalled cloud worker', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'))
    const cloud = FLEET_WORKERS.find(worker => worker.board === 'web')!
    const ready = QUEUE.map(task => ({ ...task, statusRole: 'ready' }))
    expect(eligibleReady(ready, new Date(), cloud.capabilities).map(task => task.id))
      .toEqual(['astrid-web', 'astrid-core'])
  })

  it('a title that only mentions Dependabot declares nothing', () => {
    expect(parseTaskNeeds({ title: 'Review [dependabot] astrid-windows#151: x' })).toEqual([])
  })
})
