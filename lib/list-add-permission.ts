/**
 * May this person put a task on these lists?
 *
 * The one rule every path that puts a task on a list applies: create and move
 * (services/task.service.ts), and both copies (lib/task-copy-flow.ts and
 * lib/task-batch-copy.ts, ADEV-1515). A list's owner and members may, and so may
 * its project's owner and members, who may already edit there (ADEV-1508);
 * anyone may on a collaborative public list, which is exactly what makes it
 * collaborative — so no role is required there.
 *
 * A GitHub label list asks for nothing here, whether the task carries the
 * label already or not (AWTD-1188, AWTD-1193). Nothing can be added to one
 * from Astrid by ANYONE — the label guard in lib/backends/github-labels.ts
 * refuses it by name with 400 `github_label_read_only`, and that guard runs
 * after this check. So a role test here could only decide WHICH error a
 * doomed write gets: the owner saw the named refusal and a board member saw a
 * bare 403 about a list they could not even open. One read-only thing, one
 * answer; this check steps aside and lets the guard give it.
 */

import { hasListAccess } from '@/lib/list-member-utils'
import { isGithubLabelList } from '@/lib/backends/github-labels'

interface AddTarget {
  id: string
  privacy?: string | null
  publicListType?: string | null
  listType?: string | null
  remoteNodeId?: string | null
}

/**
 * What a write path loads to ask {@link listRefusingTask}. It lives beside the
 * rule because a field left out is a silent refusal: without `project`, project
 * members got a 403 (ADEV-1508). Bounded on purpose: no member's user row.
 *
 * Not PROJECT_ACCESS_INCLUDE: that also loads the sibling lists' seats without
 * their roles, which would let a read-only seat on one list add tasks to the
 * board's status lists.
 */
export const LIST_ADD_SELECT = {
  id: true,
  name: true,
  ownerId: true,
  privacy: true,
  publicListType: true,
  isVirtual: true,
  projectId: true,
  listType: true,
  listMembers: { select: { userId: true, role: true } },
  project: { select: { ownerId: true, members: { select: { userId: true, role: true } } } },
} as const

/**
 * The first list the actor may not add a task to, if any.
 *
 * `requireRole` can only narrow the answer: it drops the collaborative-public
 * exception, for the batch copy, which has always needed a role on every target.
 */
export function listRefusingTask<T extends AddTarget>(
  lists: readonly T[],
  actorId: string,
  { requireRole = false }: { requireRole?: boolean } = {},
): T | undefined {
  return lists.find(list => {
    if (isGithubLabelList(list)) return false
    const isCollaborativePublic = !requireRole && list.privacy === 'PUBLIC' && list.publicListType === 'collaborative'
    return !hasListAccess(list as never, actorId) && !isCollaborativePublic
  })
}
