/**
 * Comprehensive list member utilities
 *
 * This module provides utilities to consistently handle list membership
 * across the application, including owners, admins, and regular members.
 */

import type { TaskList, User, ListMember } from "@/types/task"
import type { ListWithMembers } from "@/lib/task-query-utils"
import { createLogger } from '@/lib/logger'
import { listPeopleIds, type ListWithPeople } from "@/lib/list-people"
import { canUserManageList, hasExplicitListRole, getUserRoleInList } from "@/lib/list-permissions"

const log = createLogger('list-member-utils')


export interface ListMemberDefinition {
  id: string
  name?: string | null
  email: string
  image?: string | null
  role: 'owner' | 'admin' | 'member'
  isOwner: boolean
  isAdmin: boolean
  isMember: boolean
}

/**
 * Minimal interface for list-like objects with members.
 * Accepts both TaskList from types and Prisma query results.
 */
interface ListLike {
  owner?: { id: string; name?: string | null; email: string; image?: string | null } | null
  ownerId?: string
  listMembers?: Array<{
    userId: string
    role: string
    user?: { id: string; name?: string | null; email: string; image?: string | null } | null
  }> | null
  privacy?: string
}

/**
 * Get all members of a list (owners, admins, and members)
 * This provides a comprehensive view of all users who have access to the list
 */
export function getAllListMembers(list: ListLike): ListMemberDefinition[] {
  const members: ListMemberDefinition[] = []

  // Add owner
  if (list.owner) {
    members.push({
      id: list.owner.id,
      name: list.owner.name,
      email: list.owner.email,
      image: list.owner.image,
      role: 'owner',
      isOwner: true,
      isAdmin: false,
      isMember: false
    })
  }

  // Track existing IDs to avoid duplicates
  const existingIds = new Set(members.map(m => m.id))

  // Add members from listMembers table - handle both with and without user relation
  if (list.listMembers) {
    list.listMembers.forEach((member) => {
      // Handle case where member has user relation
      if (member.user && !existingIds.has(member.user.id)) {
        const memberRole = member.role === 'admin' ? 'admin' : 'member'
        members.push({
          id: member.user.id,
          name: member.user.name,
          email: member.user.email,
          image: member.user.image,
          role: memberRole,
          isOwner: false,
          isAdmin: memberRole === 'admin',
          isMember: memberRole === 'member'
        })
        existingIds.add(member.user.id)
      }
      // Handle case where we only have userId (without user relation loaded)
      // This is common when lists are fetched without including listMembers.user
      else if (!member.user && member.userId && !existingIds.has(member.userId)) {
        const memberRole = member.role === 'admin' ? 'admin' : 'member'
        members.push({
          id: member.userId,
          name: null, // User data not loaded
          email: '', // User data not loaded - could be enriched later if needed
          image: null,
          role: memberRole,
          isOwner: false,
          isAdmin: memberRole === 'admin',
          isMember: memberRole === 'member'
        })
        existingIds.add(member.userId)

        // Log in development for debugging
        if (process.env.NODE_ENV === 'development') {
          log.info({
            userId: member.userId,
            role: memberRole
          }, '[ListMembers] Added member without user relation:')
        }
      }
    })
  }

  return members
}

/**
 * Check if a user has any access to a list (owner, admin, or member)
 */
export function hasListAccess(list: ListLike, userId: string): boolean {
  // Delegates to the canonical role lookup (task e2803305). Deriving this from
  // getAllListMembers missed owners on payloads carrying `ownerId` without the
  // `owner` relation — the owner of a list was told they had no access to it.
  return hasExplicitListRole({ id: userId }, list as never)
}

/**
 * Check if a user is an admin or owner of a list.
 *
 * Delegates to the canonical role lookup (task e2803305). This used to derive
 * the answer from the assembled member list, which missed owners on payloads
 * that carry `ownerId` without a matching member row — the owner of their own
 * list was told they were not an admin.
 */
export function isListAdminOrOwner(list: ListLike, userId: string): boolean {
  return canUserManageList({ id: userId }, list as never)
}

/**
 * Check if a user is the owner of a list
 */
export function isListOwner(list: ListLike, userId: string): boolean {
  // Delegates to the canonical lookup (task e2803305). Comparing only
  // `list.owner?.id` meant a list fetched with `ownerId` and no owner relation
  // reported that nobody owned it.
  return getUserRoleInList({ id: userId }, list as never) === 'owner'
}

/**
 * Get all user IDs who have access to a list (for SSE broadcasting)
 *
 * The owner comes from `ownerId` too, not only the `owner` relation (AWTD-1348).
 * Most fanout queries load `ownerId` and `listMembers` but not `owner`, and the
 * owner of a list they created has no member row — so they were left out of
 * list_deleted broadcasts, comment notifications and cache invalidation.
 *
 * The project's owner and members are on the list too (ADEV-1580), so `project` must be loaded.
 */
export function getListMemberIds(list: ListWithPeople): string[] {
  return listPeopleIds(list)
}

/**
 * Check if a list is accessible by a user based on privacy settings
 */
export function canAccessList(list: ListLike, userId?: string): boolean {
  // Public lists are always accessible
  if (list.privacy === 'PUBLIC') {
    return true
  }

  // Private lists require membership
  if (list.privacy === 'PRIVATE' && userId) {
    return hasListAccess(list, userId)
  }

  return false
}