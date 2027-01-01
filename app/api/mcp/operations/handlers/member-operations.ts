/**
 * List member operations for MCP API
 */

import { prisma } from "@/lib/prisma"
import {
  addListMember as addListMemberService,
  changeListMemberRole,
  removeListMember as removeListMemberService,
} from "@/services/list-member.service"
import { accountForAddress } from "@/lib/auth/proven-address"
import { createListInvitation, inviteLimit } from "@/lib/list-invite"
import { onListWhere } from "@/lib/list-people"
import { resolveMCPActor } from "./shared"
import { isCustomAgentEmail } from "@/lib/brand/agent-emails"
import { agentMembership, agentRefusal, findPersonalAgent, personalAgentOwnerId } from "@/lib/custom-agents/personal-agent"
import {
  canUserManageMembers,
  getUserRoleInList,
  hasExplicitListRole,
  PROJECT_ACCESS_INCLUDE,
} from "@/lib/list-permissions"
import { assertNotOnlyViaProject, projectMembersOfList, projectRoleOnList } from "@/lib/list-via-project"

const NOT_ALLOWED = 'List not found or insufficient permissions (admin required)'

/**
 * The list with everything the permission rule reads. The query does not decide
 * who may act: one that listed "any member" beside "any admin" let every member
 * manage the roster (ADEV-1402).
 */
function loadListForMembers(listId: string) {
  return prisma.taskList.findFirst({
    where: { id: listId },
    include: {
      ...PROJECT_ACCESS_INCLUDE,
      owner: true,
      listMembers: { select: { userId: true, role: true } },
    },
  })
}

export async function getListMembers(accessToken: string, listId: string, userId: string) {
  const mcpToken = await resolveMCPActor(accessToken, userId, listId)

  const list = await prisma.taskList.findFirst({
    where: { id: listId, ...onListWhere(mcpToken.userId) },
    include: {
      ...PROJECT_ACCESS_INCLUDE,
      owner: {
        select: { id: true, name: true, email: true }
      },
      listMembers: {
        include: {
          user: {
            select: { id: true, name: true, email: true }
          }
        }
      }
    }
  })

  if (!list) {
    throw new Error('List not found or access denied')
  }

  // Combine all members using listMembers table
  const members: Array<{id: string, name?: string | null, email: string, role: string}> = []

  // Add owner
  members.push({
    ...list.owner,
    role: 'owner'
  })

  // Add all members from listMembers table
  list.listMembers.forEach(listMember => {
    // Skip owner (already added)
    if (listMember.user.id !== list.ownerId) {
      members.push({
        ...listMember.user,
        role: listMember.role
      })
    }
  })

  const projectMembers = await projectMembersOfList(list as never, mcpToken.userId)
  return { members, ...(projectMembers ? { projectMembers } : {}) }
}

export async function addListMember(accessToken: string, listId: string, typedEmail: string, role: string, userId: string) {
  const mcpToken = await resolveMCPActor(accessToken, userId, listId)

  const list = await loadListForMembers(listId)
  const caller = { id: mcpToken.userId }
  if (!list || !hasExplicitListRole(caller, list as never)) {
    throw new Error(NOT_ALLOWED)
  }

  const email = typedEmail?.trim().toLowerCase()
  if (!email) {
    throw new Error('Email is required')
  }

  const memberRole = role || 'member'
  if (!['admin', 'member'].includes(memberRole)) {
    throw new Error('Invalid role')
  }

  // A personal agent is its owner's to add (ADEV-1378): any member who can edit may bring their
  // own, as a member, and an admin may not add somebody else's. A non-admin gets one refusal for
  // everything else, which does not say whether the address has an account.
  const isAdmin = canUserManageMembers(caller, list as never)
  const agentVerdict = isCustomAgentEmail(email) ? await agentMembership(email, list.id, caller.id) : null
  if (isAdmin && agentVerdict && !agentVerdict.allowed) throw new Error((await agentRefusal(agentVerdict)).error)
  if (!isAdmin && !(agentVerdict?.allowed && memberRole === 'member')) throw new Error(NOT_ALLOWED)

  // An account that has not proven the address is theirs is invited like no account (ADEV-1626)
  const existingUser = await accountForAddress(email, id => hasExplicitListRole({ id }, list as never))

  if (existingUser) {
    // Check if user is the list owner
    if (getUserRoleInList({ id: existingUser.id }, list as never) === 'owner') {
      throw new Error('Cannot add the list owner as a member (they already have full access)')
    }

    // Check if user is already a member
    const existingMember = await prisma.listMember.findFirst({
      where: {
        listId: list.id,
        userId: existingUser.id
      }
    })

    if (existingMember) {
      throw new Error('User is already a member')
    }

    // Add existing user as member immediately. Through the service, so this
    // surface finally emits list_member_added and invalidates the new member's
    // cache — it did neither, so a member added through MCP appeared to nobody
    // until something else forced a refetch.
    await addListMemberService({
      list,
      member: {
        id: existingUser.id,
        name: existingUser.name,
        email: existingUser.email,
        image: existingUser.image,
        // Decides whether a saved filter accepts them (task aa4e7eb0).
        isAIAgent: existingUser.isAIAgent,
      },
      role: memberRole,
      actor: { id: mcpToken.userId, name: mcpToken.user?.name, email: mcpToken.user?.email },
    })

    return {
      success: true,
      message: "Member added successfully"
    }
  } else {
    // Invitation, not ListInvite: only an Invitation's link can be accepted, and only it is emailed.
    const pending = await prisma.invitation.updateMany({
      where: { listId: list.id, email, type: 'LIST_SHARING', status: 'PENDING', expiresAt: { gt: new Date() } },
      data: { role: memberRole }
    })
    if (pending.count > 0) {
      return {
        success: true,
        message: "Invitation updated successfully"
      }
    }

    if (await inviteLimit(mcpToken.userId)) {
      throw new Error('Too many invitations. Please try again later.')
    }
    await createListInvitation({
      list,
      inviter: { id: mcpToken.userId, name: mcpToken.user?.name, email: mcpToken.user?.email },
      email,
      role: memberRole === 'admin' ? 'admin' : 'member',
    })

    return {
      success: true,
      message: "Invitation sent successfully"
    }
  }
}

export async function updateListMember(accessToken: string, listId: string, memberId: string, role: string, userId: string) {
  const mcpToken = await resolveMCPActor(accessToken, userId, listId)

  const list = await loadListForMembers(listId)
  if (!list || !canUserManageMembers({ id: mcpToken.userId }, list as never)) {
    throw new Error(NOT_ALLOWED)
  }

  if (!['admin', 'member'].includes(role)) {
    throw new Error('Invalid role')
  }

  // Check if member exists
  const existingMember = await prisma.listMember.findFirst({
    where: {
      listId: list.id,
      userId: memberId
    }
  })

  // Somebody here through the project may have no seat; the service gives or takes one (rule R4).
  if (!existingMember && !(await projectRoleOnList(list.id, memberId))) {
    throw new Error('Member not found')
  }

  // If demoting from admin to member, check if this would remove the last admin
  if (existingMember?.role === 'admin' && role !== 'admin') {
    const adminCount = await prisma.listMember.count({
      where: {
        listId: list.id,
        role: 'admin'
      }
    })

    const totalAdmins = adminCount + (list.ownerId ? 1 : 0)

    if (totalAdmins <= 1) {
      throw new Error('Cannot remove the last admin')
    }
  }

  const updated = await changeListMemberRole({
    list,
    member: { id: memberId },
    role,
    actor: { id: mcpToken.userId, name: mcpToken.user?.name, email: mcpToken.user?.email },
  })
  // The list's owner, in its project too, has no seat to change.
  if (!updated) throw new Error('Member not found')

  return { success: true, message: `Member role updated to ${role}` }
}

export async function removeListMember(accessToken: string, listId: string, memberId?: string, email?: string, isInvitation?: boolean, userId?: string) {
  const mcpToken = await resolveMCPActor(accessToken, userId, listId)

  const list = await loadListForMembers(listId)
  // Anyone may leave, or take their own agent off (ADEV-1378); removing somebody else, or an
  // invitation, takes an admin.
  const isRemovingOwn = async () => !isInvitation && !!memberId && (memberId === mcpToken.userId ||
    personalAgentOwnerId(await findPersonalAgent({ id: memberId })) === mcpToken.userId)
  if (!list || (!canUserManageMembers({ id: mcpToken.userId }, list as never) && !(await isRemovingOwn()))) {
    throw new Error(NOT_ALLOWED)
  }

  if (!memberId && !email) {
    throw new Error('Member ID or email is required')
  }

  if (isInvitation) {
    if (!email) {
      throw new Error('Email is required to cancel an invitation')
    }

    const cancelled = await prisma.invitation.updateMany({
      where: { listId: list.id, email: email.trim().toLowerCase(), type: 'LIST_SHARING', status: 'PENDING' },
      data: { status: 'EXPIRED' }
    })
    // Rows from before MCP sent real invitations.
    const deleteResult = await prisma.listInvite.deleteMany({
      where: {
        listId: list.id,
        email
      }
    })

    if (cancelled.count + deleteResult.count === 0) {
      throw new Error('Invitation not found')
    }

    return { success: true, message: "Invitation cancelled successfully" }
  }

  if (!memberId) {
    throw new Error('Member ID is required to remove a member')
  }

  // Check if this would remove the last admin
  const memberToRemove = await prisma.listMember.findFirst({
    where: {
      listId: list.id,
      userId: memberId
    }
  })

  if (!memberToRemove) {
    await assertNotOnlyViaProject(list.id, memberId)
    throw new Error('Member not found')
  }

  if (memberToRemove.role === 'admin') {
    const adminCount = await prisma.listMember.count({
      where: {
        listId: list.id,
        role: 'admin'
      }
    })

    const totalAdmins = adminCount + (list.ownerId ? 1 : 0)

    if (totalAdmins <= 1) {
      throw new Error('Cannot remove the last admin')
    }
  }

  await removeListMemberService({
    list,
    member: { id: memberId },
    actor: { id: mcpToken.userId, name: mcpToken.user?.name, email: mcpToken.user?.email },
  })

  return { success: true, message: "Member removed successfully" }
}
