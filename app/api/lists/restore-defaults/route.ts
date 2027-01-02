import { NextRequest, NextResponse } from "next/server"
import { getUnifiedSession } from "@/lib/session-utils"
import { prisma } from "@/lib/prisma"
import { createDefaultList, STARTER_LISTS, type DefaultListType } from "@/lib/default-lists"
import { createLogger } from '@/lib/logger'
import { deleteListsWithImageRelease } from '@/lib/images/update-list-image'
import { usesAgents } from '@/services/assigned-to-me-filter.service'
import { afterListCreated } from '@/services/list-update.service'

const log = createLogger('lists.restore-defaults')


export async function POST(request: NextRequest) {
  try {
    const session = await getUnifiedSession()

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 }
      )
    }

    const userId = session.user.id

    // "Assigned to Me" is for people who use agents (ADEV-1743)
    const withAgents = await usesAgents(userId)
    const types: DefaultListType[] = withAgents ? [...STARTER_LISTS, 'assigned-to-me'] : [...STARTER_LISTS]

    // First, remove existing default saved filters for this user
    // Delete by virtualListType AND by name to prevent duplicates
    const defaultNames = ["Today", "Not in a List", "I've Assigned"]
    await deleteListsWithImageRelease((list, { fns }) => fns.and(
      list.ownerId.eq(userId),
      list.isVirtual.eq(true),
      fns.or(
        list.virtualListType.in(types),
        list.name.in(defaultNames),
      ),
    ))

    // They have it now, so turning on an agent later must not add a second one
    if (withAgents) {
      await prisma.user.updateMany({
        where: { id: userId, assignedToMeFilterAt: null },
        data: { assignedToMeFilterAt: new Date() }
      })
    }

    const createdLists = []
    for (const type of types) {
      const list = await createDefaultList(userId, type)
      await afterListCreated({ listId: list.id, actor: { id: userId, name: session.user.name } })
      createdLists.push(list)
    }

    return NextResponse.json({
      success: true,
      message: "Default saved filters restored successfully",
      count: createdLists.length
    })

  } catch (error) {
    log.error({ err: error }, "Error restoring default lists:")
    return NextResponse.json(
      { error: "Failed to restore default saved filters" },
      { status: 500 }
    )
  }
}
