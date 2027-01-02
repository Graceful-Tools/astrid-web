/** ADEV-1697: a polled path asks about all its channels in one query, by the same rule as one channel. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Whose organizations a person belongs to is still asked on Prisma 7.
const db = vi.hoisted(() => ({ gitHubInstallationAccess: { findMany: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: db }))

import { canAccessChatChannel, canAccessChatChannels } from '@/lib/chat-access'
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

const list = (over: Record<string, unknown>) => ({
  ownerId: 'owner',
  privacy: 'PRIVATE',
  publicListType: null,
  listMembers: [],
  project: null,
  ...over,
})
const org = (githubInstallationId: number) => ({
  privacy: 'PUBLIC',
  publicListType: 'collaborative',
  project: { githubInstallationId, ownerId: 'owner', members: [] },
})
const CHANNELS = [
  { id: 'personal', virtualKey: 'virtual-chat:ana:my-tasks', list: null },
  { id: 'member', virtualKey: null, list: list({ listMembers: [{ userId: 'ana', role: 'member' }] }) },
  { id: 'private', virtualKey: null, list: list({}) },
  { id: 'public', virtualKey: null, list: list({ privacy: 'PUBLIC', publicListType: 'collaborative' }) },
  { id: 'copy-only', virtualKey: null, list: list({ privacy: 'PUBLIC', publicListType: 'copy_only' }) },
  { id: 'org-7', virtualKey: null, list: list(org(7)) },
  { id: 'org-8', virtualKey: null, list: list(org(8)) },
  { id: 'no-list', virtualKey: null, list: null },
]
const IDS = [...CHANNELS.map(channel => channel.id), 'gone']

describe('canAccessChatChannels (ADEV-1697)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prisma8.reset()
    prisma8.answer('ChatChannel.all', ({ where: [by] }: FakeCall) =>
      CHANNELS.filter(channel => (by as { id: { in: string[] } }).id.in.includes(channel.id)))
    prisma8.answer('ChatChannel.first', ({ where: [by] }: FakeCall) =>
      CHANNELS.find(channel => channel.id === (by as { id: string }).id) ?? null)
    // Ana belongs to installation 7, Ben to none.
    db.gitHubInstallationAccess.findMany.mockImplementation(async ({ where }) =>
      where.userId === 'ana' ? [{ installationId: 7 }] : [],
    )
  })

  it("reads every channel in one query, and each person's organizations at most once", async () => {
    const pairs = IDS.map(channelId => ({ channelId, userId: 'ana' }))
    expect(await canAccessChatChannels(pairs)).toEqual([true, true, false, true, false, true, false, false, false])
    expect(prisma8.calls('ChatChannel.all')).toHaveLength(1)
    expect(prisma8.calls('ChatChannel.first')).toEqual([])
    expect(db.gitHubInstallationAccess.findMany).toHaveBeenCalledOnce()
  })

  it('answers each person for themselves when several share a channel', async () => {
    const pairs = ['ana', 'ben'].flatMap(userId => IDS.map(channelId => ({ channelId, userId })))
    const batch = await canAccessChatChannels(pairs)
    const single = await Promise.all(pairs.map(pair => canAccessChatChannel(pair.channelId, pair.userId)))
    expect(batch).toEqual(single)
    expect(batch[pairs.findIndex(p => p.userId === 'ben' && p.channelId === 'org-7')]).toBe(false)
    expect(batch[pairs.findIndex(p => p.userId === 'ben' && p.channelId === 'personal')]).toBe(false)
  })

  it('asks nothing when there is nothing to ask', async () => {
    expect(await canAccessChatChannels([])).toEqual([])
    expect(prisma8.calls('ChatChannel.all')).toEqual([])
  })
})
