/**
 * ADEV-1668: the tasks our automation files for a person are not ideas to clarify.
 *
 * ADEV-1667 ("Worker stalled: Windows PC") came back in `inbox.ideas` and woke a cloud run that had
 * nothing to do. It is rewritten hourly, so each hour of a stall could wake another one.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { awaitsClarification } from '@/lib/inbox-ideas'
import { CREDENTIALS, type CredentialId, taskFor } from '@/scripts/lib/credential-expiry'
import { FLEET_WORKERS, stallTaskFields } from '@/scripts/lib/fleet-heartbeat'
import { renewalDescription } from '@/scripts/lib/harness-start'

const NOW = new Date('2027-01-01T06:00:00Z')
vi.useFakeTimers()
vi.setSystemTime(NOW)
const isIdea = (description: string) => awaitsClarification({ description, comments: [] })

describe('ADEV-1668: automated tasks for a person stay out of inbox.ideas', () => {
  it.each(FLEET_WORKERS.map(worker => [worker.machine, worker] as const))('stall task: %s', (_machine, worker) => {
    const { description } = stallTaskFields({
      worker,
      lastClaim: null,
      lastQueueCheck: null,
      oldestReady: { identifier: 'ADEV-1', title: 'A fix', since: NOW },
      eligibleCount: 1,
      now: NOW,
      runUrl: 'RUN',
    })
    expect(isIdea(description)).toBe(false)
  })

  it.each(Object.keys(CREDENTIALS) as CredentialId[])('credential task: %s', id => {
    const failed = taskFor(id, { action: 'file', urgency: 'failed', detail: 'refused' }, { now: NOW, runUrl: 'RUN' })
    const expiring = taskFor(id, { action: 'file', urgency: 'expiring', expiresAt: NOW, detail: 'expires in 0 days' }, { now: NOW, runUrl: 'RUN' })
    expect(isIdea(failed.description)).toBe(false)
    expect(isIdea(expiring.description)).toBe(false)
  })

  it('Claude token renewal task', () => {
    expect(isIdea(renewalDescription({ runUrl: 'RUN', repo: 'o/r' }))).toBe(false)
  })
})
