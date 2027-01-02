/**
 * Server-side helpers used across POST/DELETE/PATCH handlers in
 * app/api/lists/[id]/members/route.ts. Each handler had its own copy of
 * the same three patterns:
 *
 *   - "invalidate userLists + userTasks Redis cache for these userIds"
 *   - "load the list with owner + listMembers.user so we can derive
 *      getListMemberIds(...) for SSE / cache fanout"
 *   - "check we're not about to leave the list with zero admins"
 *
 * Centralising them removes ~80 lines of duplication and makes the
 * "would-leave-no-admins" invariant a single function instead of three
 * subtly different inlines.
 *
 * Not to be confused with lib/list-member-utils.ts (read-side helpers
 * for permission/role checks against an in-memory list shape).
 */

import { getPrisma8 } from "./prisma8"
import { RedisCache } from "./redis"
import { createLogger } from "./logger"
import { SAFE_USER_NAMES } from "./user-select"

const log = createLogger("list-member-operations")

/**
 * Invalidate the per-user Redis cache (userLists + userTasks) for every
 * supplied userId. Errors are logged but never thrown — cache invalidation
 * must not fail the surrounding write.
 */
export async function invalidateMemberCaches(userIds: string[]): Promise<void> {
  if (userIds.length === 0) return
  try {
    await Promise.all(
      userIds.flatMap(id => [
        RedisCache.invalidate.userListsAllVersions(id),
        RedisCache.del(RedisCache.keys.userTasks(id)),
      ]),
    )
  } catch (err) {
    log.error({ err, userIds }, "Failed to invalidate member caches")
  }
}

/** Convenience for the single-user case (most common call site). */
export function invalidateMemberCache(userId: string): Promise<void> {
  return invalidateMemberCaches([userId])
}

/**
 * Load a list with the relations needed to derive member IDs for SSE /
 * cache fanout: owner + listMembers.user.
 */
export async function loadListWithMembers(listId: string) {
  const db = await getPrisma8()
  return db.orm.public.TaskList
    .where({ id: listId })
    .include("owner", user => user.select(...SAFE_USER_NAMES))
    .include("listMembers", members => members.include("user", user => user.select(...SAFE_USER_NAMES)))
    .first()
}

/**
 * Predicate for the "would this leave us with zero admins?" check.
 * Returns true if the operation should be blocked. The list owner counts
 * as an admin. Returns false unconditionally if `removingAdmin` is false
 * (i.e. the caller isn't actually demoting/removing an admin), so callers
 * can pass through unconditionally.
 *
 * Caller picks the error message — different routes phrase the rejection
 * differently ("Cannot remove..." vs "Cannot leave as...").
 */
export async function isLastAdminInList(args: {
  listId: string
  removingAdmin: boolean
}): Promise<boolean> {
  if (!args.removingAdmin) return false

  const db = await getPrisma8()
  const { adminCount } = await db.orm.public.ListMember
    .where({ listId: args.listId, role: "admin" })
    .aggregate(admins => ({ adminCount: admins.count() }))
  const list = await db.orm.public.TaskList.where({ id: args.listId }).select("ownerId").first()

  const totalAdmins = adminCount + (list?.ownerId ? 1 : 0)
  return totalAdmins <= 1
}
