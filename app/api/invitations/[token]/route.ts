import { NextRequest, NextResponse } from "next/server"
import { getUnifiedSession } from "@/lib/session-utils"
import { prisma } from "@/lib/prisma"
import type { RouteContextParams } from "@/types/next"
import { createLogger } from '@/lib/logger'
import { senderMayStillInvite } from '@/lib/invitation-sender'
import { assertNotOwnSeatViaProject, OWN_SEAT_VIA_PROJECT_BODY, OwnSeatViaProjectError } from '@/lib/list-own-seat'
import { announceListMemberAdded, assertSavedFilterHoldsNoTasks } from '@/services/list-member.service'
import { projectPeopleRefusalResponse } from '@/lib/project-member-routes'
import { acceptProjectInvitation, invitedProjectName, ProjectPeopleRefusal } from '@/services/project-member.service'
import { updateTaskWithSideEffects } from '@/services/task.service'
import { safeUserSelect } from '@/lib/user-select'

const log = createLogger('invitations.[token]')

function maskEmail(email: string): string {
  const [localPart, domain] = email.split('@')
  if (!domain) return '***'
  if (localPart.length <= 2) return `${localPart[0] || '*'}***@${domain}`
  return `${localPart[0]}***${localPart.at(-1)}@${domain}`
}

export async function GET(request: NextRequest, context: RouteContextParams<{ token: string }>) {
  try {
    const session = await getUnifiedSession(request)
    const { token } = await context.params

    const invitation = await prisma.invitation.findUnique({
      where: { token },
      include: {
        sender: {
          select: { name: true, email: true }
        }
      }
    })

    if (!invitation) {
      return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    }

    if (invitation.status !== "PENDING") {
      return NextResponse.json({ error: "Invitation already processed" }, { status: 410 })
    }

    if (invitation.expiresAt < new Date()) {
      await prisma.invitation.update({
        where: { id: invitation.id },
        data: { status: "EXPIRED" }
      })
      return NextResponse.json({ error: "Invitation expired" }, { status: 410 })
    }

    const projectName = invitation.type === "PROJECT_SHARING" ? await invitedProjectName(invitation.projectId) : undefined
    if (projectName === null) {
      return NextResponse.json({ error: "This invitation is no longer valid" }, { status: 410 })
    }

    const canViewPrivateDetails =
      session?.user?.id === invitation.senderId ||
      session?.user?.email?.toLowerCase() === invitation.email.toLowerCase()

    return NextResponse.json({ invitation: {
      id: invitation.id,
      ...(canViewPrivateDetails
        ? {
            email: invitation.email,
            message: invitation.message,
          }
        : { emailHint: maskEmail(invitation.email) }),
      type: invitation.type,
      // The link itself is the invitation, and its email already names the project.
      ...(projectName ? { projectName } : {}),
      sender: canViewPrivateDetails
        ? invitation.sender
        : { name: invitation.sender?.name || null },
      expiresAt: invitation.expiresAt
    }})
  } catch (error) {
    log.error({ err: error }, "Error fetching invitation:")
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function POST(request: NextRequest, context: RouteContextParams<{ token: string }>) {
  try {
    const session = await getUnifiedSession(request)
    const { token } = await context.params

    if (!session?.user?.id) {
      return NextResponse.json({ error: "Must be logged in to accept invitation" }, { status: 401 })
    }

    const invitation = await prisma.invitation.findUnique({
      where: { token },
      include: {
        sender: { select: safeUserSelect }
      }
    })

    if (!invitation) {
      return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    }

    if (invitation.status !== "PENDING") {
      return NextResponse.json({ error: "Invitation already processed" }, { status: 410 })
    }

    if (invitation.expiresAt < new Date()) {
      await prisma.invitation.update({
        where: { id: invitation.id },
        data: { status: "EXPIRED" }
      })
      return NextResponse.json({ error: "Invitation expired" }, { status: 410 })
    }

    // Verify the user's email matches the invitation
    if (session.user.email !== invitation.email) {
      return NextResponse.json({ 
        error: "Email mismatch. Please sign in with the invited email address." 
      }, { status: 403 })
    }

    // Joining a project locks it and reads the inviter's role in its own transaction (ADEV-1581).
    if (invitation.type === "PROJECT_SHARING") {
      const { id, name, email, image } = await prisma.user.findUniqueOrThrow({
        where: { id: session.user.id },
        select: { id: true, name: true, email: true, image: true },
      })
      const { role } = await acceptProjectInvitation({ invitation, person: { id, name, email, image } })
      return NextResponse.json({
        success: true,
        message: "Invitation accepted successfully",
        result: { projectId: invitation.projectId, role },
      })
    }

    // An invitation somebody sent themselves is a seat they give themselves (ADEV-1592).
    if (invitation.type === "LIST_SHARING" && invitation.listId && invitation.senderId === session.user.id) {
      await assertNotOwnSeatViaProject({
        listId: invitation.listId,
        actorId: invitation.senderId,
        memberId: session.user.id,
        role: invitation.role || "member",
      })
    }

    // Accept the invitation and perform the appropriate action
    const joinedList = await prisma.$transaction(async (tx) => {
      if (!(await senderMayStillInvite(tx, invitation))) throw new ProjectPeopleRefusal("INVITATION_NOT_VALID", 410)

      // Update invitation status
      await tx.invitation.update({
        where: { id: invitation.id },
        data: { 
          status: "ACCEPTED",
          receiverId: session.user!.id
        }
      })

      let joinedList = null

      // Perform the invitation-specific action
      switch (invitation.type) {
        case "TASK_ASSIGNMENT":
          // Assigned after the transaction, through the task service (below).
          break

        case "LIST_SHARING":
          if (invitation.listId) {
            // Add user to ListMember table based on the role specified in the invitation
            const role = invitation.role || "member"
            await assertSavedFilterHoldsNoTasks(invitation.listId)

            // Create or update list member entry
            await tx.listMember.upsert({
              where: {
                listId_userId: {
                  listId: invitation.listId,
                  userId: session.user!.id
                }
              },
              update: {
                role: role === "admin" ? "admin" : "member"
              },
              create: {
                listId: invitation.listId,
                userId: session.user!.id,
                role: role === "admin" ? "admin" : "member"
              }
            })

            // The list with its new member, for the announcement below
            joinedList = await tx.taskList.findUnique({
              where: { id: invitation.listId },
              include: {
                owner: { select: safeUserSelect },
                listMembers: { include: { user: { select: safeUserSelect } } }
              }
            })
          }
          break

        case "WORKSPACE_INVITE":
          // For workspace invites, just mark as accepted
          // Additional workspace setup could be done here
          break
      }

      return joinedList
    })

    // Accepting a task assignment assigns through the task service, so the
    // task's audience hears about it and the change is in its history — it was
    // a raw write inside the transaction (spec §5.2 step 6). Self-assignment
    // needs no permission.
    if (invitation.type === "TASK_ASSIGNMENT" && invitation.taskId) {
      const assignment = await updateTaskWithSideEffects({
        taskId: invitation.taskId,
        actorId: session.user.id,
        actorName: session.user.name || session.user.email || 'Someone',
        actorType: 'user',
        intent: { assigneeId: session.user.id },
      })
      if (!assignment.ok) {
        return NextResponse.json({ error: assignment.error }, { status: assignment.status })
      }
    }

    // The membership is committed: tell the list, the member service's way
    // (caches and list_member_added). Accepting used to be silent, so the list
    // showed the new member only after everyone refreshed (spec §5.2 step 6).
    // The write itself stays in the transaction that marks the invitation used.
    if (joinedList) {
      try {
        await announceListMemberAdded({
          list: joinedList,
          member: { id: session.user.id, name: session.user.name, email: session.user.email },
          role: invitation.role === "admin" ? "admin" : "member",
          actor: { id: invitation.senderId ?? session.user.id, name: invitation.sender?.name, email: invitation.sender?.email },
        })
      } catch (err) {
        log.error({ err }, "Failed to announce an accepted list invitation")
      }
    }

    // Nothing about the list or task: the invite page reads neither (ADEV-1597).
    return NextResponse.json({
      success: true,
      message: "Invitation accepted successfully"
    })

  } catch (error) {
    if (error instanceof OwnSeatViaProjectError) {
      return NextResponse.json(OWN_SEAT_VIA_PROJECT_BODY, { status: 403 })
    }
    if (error instanceof ProjectPeopleRefusal) return projectPeopleRefusalResponse(error)
    log.error({ err: error }, "Error accepting invitation:")
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, context: RouteContextParams<{ token: string }>) {
  try {
    const session = await getUnifiedSession(request)
    const { token } = await context.params

    if (!session?.user?.id) {
      return NextResponse.json({ error: "Must be logged in to decline invitation" }, { status: 401 })
    }

    const invitation = await prisma.invitation.findUnique({
      where: { token }
    })

    if (!invitation) {
      return NextResponse.json({ error: "Invitation not found" }, { status: 404 })
    }

    if (invitation.status !== "PENDING") {
      return NextResponse.json({ error: "Invitation already processed" }, { status: 410 })
    }

    const canDecline =
      session.user.id === invitation.senderId ||
      session.user.email?.toLowerCase() === invitation.email.toLowerCase()
    if (!canDecline) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    await prisma.invitation.update({
      where: { id: invitation.id },
      data: { status: "DECLINED" }
    })

    return NextResponse.json({ success: true, message: "Invitation declined" })
  } catch (error) {
    log.error({ err: error }, "Error declining invitation:")
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
