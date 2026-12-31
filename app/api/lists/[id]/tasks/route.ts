import { type NextRequest, NextResponse } from "next/server"
import { safeUserSelect } from '@/lib/user-select'
import { getUnifiedSession } from "@/lib/session-utils"
import { LIST_PROJECT_PEOPLE } from "@/lib/list-people"
import { prisma } from "@/lib/prisma"
import { Prisma } from "@prisma/client"
import { hasListAccess } from "@/lib/list-member-utils"
import type { RouteContextParams } from "@/types/next"
import { createLogger } from '@/lib/logger'
import { hideProjectAddresses } from '@/lib/project-addresses'

const log = createLogger('lists.[id].tasks')


export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, context: RouteContextParams<{ id: string }>) {
  try {
    const session = await getUnifiedSession()

    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id: listId } = await context.params
    const { searchParams } = new URL(request.url)
    const completionFilter = searchParams.get('completion') || 'all' // 'all', 'completed', 'incomplete'

    // Check if list exists and user has access
    const list = await prisma.taskList.findUnique({
      where: { id: listId },
      include: {
        owner: { select: safeUserSelect },
        listMembers: {
          include: {
            user: { select: safeUserSelect }
          }
        },
        project: LIST_PROJECT_PEOPLE,
      }
    })

    if (!list) {
      return NextResponse.json({ error: "List not found" }, { status: 404 })
    }

    // Check if user has access to this list
    const canAccess = hasListAccess(list as any, session.user.id)
    if (!canAccess) {
      return NextResponse.json({ error: "Forbidden - You don't have access to this list" }, { status: 403 })
    }

    // Build where clause based on completion filter
    const completionWhere: Prisma.TaskWhereInput = (() => {
      switch (completionFilter) {
        case 'completed':
          return { completed: true }
        case 'incomplete':
          return { completed: false }
        case 'all':
        default:
          return {}
      }
    })()

    // Fetch tasks that belong to this list
    const tasks = await prisma.task.findMany({
      where: {
        lists: {
          some: {
            id: listId
          }
        },
        ...completionWhere
      },
      include: {
        assignee: { select: safeUserSelect },
        creator: { select: safeUserSelect },
        lists: {
          include: {
            owner: { select: safeUserSelect },
            listMembers: {
              include: {
                user: { select: safeUserSelect }
              }
            }
          }
        },
        comments: {
          include: {
            author: { select: safeUserSelect },
            secureFiles: true,
          },
          orderBy: {
            createdAt: "desc",
          },
        },
        attachments: true,
      },
      orderBy: {
        createdAt: "desc",
      },
    })

    return NextResponse.json({
      listId,
      listName: list.name,
      completionFilter,
      taskCount: tasks.length,
      tasks: await hideProjectAddresses(session.user.id, tasks)
    })
  } catch (error) {
    log.error({ err: error }, "Error fetching tasks for list:")
    return NextResponse.json(
      { error: "Failed to fetch tasks" },
      { status: 500 }
    )
  }
}
