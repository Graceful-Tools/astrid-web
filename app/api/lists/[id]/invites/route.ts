import { NextRequest, NextResponse } from "next/server"
import { getUnifiedSession } from "@/lib/session-utils"
import { getPrisma8 } from "@/lib/prisma8"
import { canUserManageMembers, getUserRoleInList, prismaToTaskList } from "@/lib/list-permissions"
import type { RouteContextParams } from "@/types/next"
import { createLogger } from '@/lib/logger'

const log = createLogger('lists.[id].invites')


export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/lists/[id]/invites - Get pending invitations for a list
export async function GET(
  request: NextRequest,
  context: RouteContextParams<{ id: string }>
) {
  try {
    const session = await getUnifiedSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id: listId } = await context.params

    // Get the list
    const db = await getPrisma8()
    const list = await db.orm.public.TaskList.where({ id: listId }).first()

    if (!list) {
      return NextResponse.json({ error: "List not found" }, { status: 404 })
    }

    // Check if user has permission to view invitations
    const currentUser = { id: session.user.id, email: session.user.email!, name: session.user.name, createdAt: new Date() }
    const taskList = prismaToTaskList(list)
    
    if (!canUserManageMembers(currentUser, taskList)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 })
    }

    // Get pending invitations for this list
    const invitations = await db.orm.public.Invitation
      .where({ listId, status: "PENDING", type: "LIST_SHARING" })
      .where(invitation => invitation.expiresAt.gt(new Date())) // Only non-expired invitations
      .select("id", "email", "role", "message", "createdAt", "expiresAt")
      .include("sender", user => user.select("id", "name", "email"))
      .orderBy(invitation => invitation.createdAt.desc())
      .all()

    return NextResponse.json({ invites: invitations })
  } catch (error) {
    log.error({ err: error }, "Error fetching list invitations:")
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
