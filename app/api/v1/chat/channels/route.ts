/**
 * Chat Channels API
 *
 * POST /api/v1/chat/channels — get-or-create a channel for a listId or virtualKey
 *
 * Moved here from the legacy /api/chat/channels, which this route used to
 * re-export, when that path was deleted (AWTD-839). Authenticated through
 * withAuth with chat:write, like the other chat writes (AWTD-1402).
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { getPrisma8 } from '@/lib/prisma8'
import { projectPeople } from '@/lib/prisma8-shapes'
import { getOrCreateChatChannel } from '@/lib/chat-channel'
import { parseVirtualChatKey } from '@/lib/chat-channel-eligibility'
import { listPeopleIds } from '@/lib/list-people'

export const POST = withAuth(
  { scopes: ['chat:write'], tag: 'v1.chat.channels' },
  async (req, auth) => {
    const body = await req.json()
    const { listId, virtualKey } = body

    if (!listId && !virtualKey) {
      return NextResponse.json(
        { error: 'Either listId or virtualKey is required' },
        { status: 400 }
      )
    }

    // For real list channels, verify the user has access to the list
    if (listId) {
      const db = await getPrisma8()
      const list = await db.orm.public.TaskList
        .where({ id: listId })
        .select('ownerId', 'name', 'privacy', 'publicListType')
        .include('listMembers', members => members.select('userId'))
        .include('project', projectPeople(db.orm.public))
        .first()

      if (!list) {
        return NextResponse.json({ error: 'List not found' }, { status: 404 })
      }

      const isOnList = listPeopleIds(list).includes(auth.userId)
      const publicType = String(list.publicListType || '').toLowerCase()
      const isPublicCollaborative = list.privacy === 'PUBLIC' && publicType === 'collaborative'

      if (!isOnList && !isPublicCollaborative) {
        return NextResponse.json({ error: 'Forbidden', code: 'LIST_ACCESS' }, { status: 403 })
      }

      // Get or create channel for this list
      const channel = await getOrCreateChatChannel({ listId }, list.name)

      return NextResponse.json({ channel })
    }

    // For virtual channels, verify the user owns the virtualKey
    if (virtualKey) {
      const parsed = parseVirtualChatKey(virtualKey)
      if (!parsed || parsed.userId !== auth.userId) {
        return NextResponse.json({ error: 'Forbidden', code: 'VIRTUAL_KEY' }, { status: 403 })
      }

      const channel = await getOrCreateChatChannel({ virtualKey }, parsed.type || 'Chat')

      return NextResponse.json({ channel })
    }

    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
)
