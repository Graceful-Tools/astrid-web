/**
 * ADEV-1695: an OS notification and its row in the app are one notification. Both are written by
 * notificationCopy; these pin what it says.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { BRAND } from '@/lib/brand/config'
import { getUserNotificationTranslator } from '@/lib/i18n/user-locale'
import { notificationCopy, type NotificationCopyInput } from '@/lib/notification-copy'
import type { NotificationKind } from '@/lib/notifications'

const inLanguage = async (locale: string, input: NotificationCopyInput) =>
  notificationCopy(await getUserNotificationTranslator({ user: { findUnique: async () => ({ locale }) } } as never, 'u1'), input)
const say = (input: NotificationCopyInput) => inLanguage('en', input)

const task = { identifier: 'AST-1', title: 'Ship the thing' }

describe('what a notification says (ADEV-1695)', () => {
  it('says who when there is a name, and the plain words when there is not (ADEV-1433)', async () => {
    const kinds: NotificationKind[] = ['commented', 'replied', 'mentioned', 'assigned', 'status_changed', 'agent_quiet']
    const titles = (actorName: string | null) =>
      Promise.all(kinds.map(async kind => (await say({ kind, actorName, task })).title))

    expect(await titles('Jon Paris')).toEqual([
      'Comment from Jon Paris', 'Reply from Jon Paris', 'Jon Paris mentioned you', 'Assigned by Jon Paris',
      'Status changed', 'Agent went quiet',
    ])
    expect(await titles(null)).toEqual(['Commented', 'Replied', 'Mentioned', 'Assigned', 'Status changed', 'Agent went quiet'])
  })

  it('quotes the comment as a person reads it, with its task', async () => {
    expect(await say({ kind: 'commented', actorName: 'Ana', task, comment: '@[Jon](u1) is this done?' }))
      .toEqual({ title: 'Comment from Ana', body: '"@Jon is this done?" in AST-1 · Ship the thing' })
  })

  it('names the task alone when the reader may not read the comment', async () => {
    expect((await say({ kind: 'commented', actorName: 'Ana', task })).body).toBe('AST-1 · Ship the thing')
  })

  it('leads with the question when the task waits on the reader', async () => {
    expect(await say({ kind: 'assigned', actorName: 'Claude', task, waiting: true, comment: 'Blue or green?\n\nBoth work.' }))
      .toEqual({ title: 'Claude is waiting on you', body: 'Blue or green?' })
    expect(await say({ kind: 'assigned', task, waiting: true }))
      .toEqual({ title: `${BRAND.appName} is waiting on you`, body: 'AST-1 · Ship the thing' })
  })

  it("speaks the reader's language", async () => {
    const german = await inLanguage('de', { kind: 'assigned', actorName: 'Ana', task })
    expect(german.title).toContain('Ana')
    expect(german.title).not.toBe('Assigned by Ana')
  })
})
