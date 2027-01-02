/**
 * A merge card answered by somebody who may not approve it (ADEV-1717).
 *
 * Only a board owner's "1 — Land it" lands a PR (lib/merge-approval.ts), but any reply makes a card
 * inert in every app. So the server answers the tap as it arrives: the agent that wrote the card says
 * why the tap did not count and posts the card again, and the owner gets the task, in Ready. A claim
 * that reaches the thread first does the same (services/fixall-claim.service.ts, ADEV-1716).
 *
 * Run from the post-comment side effects, not the agent wake hook, which is off on boards that are
 * not enrolled. Never throws.
 */
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { handoffAwaitingOwner, ownerMustApproveComment } from '@/lib/fixall-claim'
import { heldByOwner, mergeCardHandover, mergeCardTappedByNonOwner } from '@/lib/merge-approval'
import { READY_STATUS_ROLE } from '@/lib/task-status'
import { postCommentAs } from '@/services/post-comment-as'
import { updateTaskWithSideEffects } from '@/services/task.service'

const log = createLogger('merge-card-tap')

/** How many recent comments to read for the card, as the claim route does. */
const RECENT_COMMENTS = 100

export async function answerNonOwnerMergeTap(args: { taskId: string; commentId: string }): Promise<void> {
  const { taskId, commentId } = args
  try {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: {
        completed: true,
        statusRole: true,
        assignee: { select: { id: true } },
        lists: { select: { id: true, ownerId: true } },
        comments: {
          orderBy: { createdAt: 'desc' },
          take: RECENT_COMMENTS,
          select: { id: true, authorId: true, content: true, createdAt: true, author: { select: { isAIAgent: true } } },
        },
      },
    })
    const reply = task?.comments.find(comment => comment.id === commentId)
    // In Testing the work is already on main: there is nothing left to approve.
    if (!task || !reply || task.completed || task.statusRole === 'testing') return
    const card = mergeCardTappedByNonOwner({ task, comments: task.comments, reply })
    if (!card) return

    // Before the move: the owner's notification quotes the agent's newest comment.
    const handoff = handoffAwaitingOwner(task.comments, task.lists)?.handoff
    const posted = await postCommentAs({ taskId, authorId: card.authorId, content: ownerMustApproveComment({ card, handoff }) })
    if (!posted.ok) {
      log.warn({ taskId, error: posted.error }, 'Could not post the merge card again')
      return
    }

    // A task still in Doing stays with its agent: the ship bot hands it over once nothing else holds
    // the PR (ADEV-1399). Waiting has a condition of its own.
    const inReady = task.statusRole === READY_STATUS_ROLE
    const ownerHolds = heldByOwner(task)
    const handover = mergeCardHandover(task)
    if (!handover || (task.statusRole !== null && !inReady) || (ownerHolds && inReady)) return
    const moved = await updateTaskWithSideEffects({
      taskId,
      actorId: card.authorId,
      actorType: 'agent',
      intent: ownerHolds ? { statusRole: handover.statusRole } : handover,
    })
    if (!moved.ok) log.warn({ taskId, error: moved.error }, 'Could not give the task back to the board owner')
  } catch (err) {
    log.error({ err, taskId }, 'Failed to answer a merge card tapped by a non-owner')
  }
}
