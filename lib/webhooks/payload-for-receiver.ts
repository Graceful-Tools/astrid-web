import { hideProjectAddresses } from '@/lib/project-addresses'
import type { TaskAssignmentWebhookPayload } from './types'

/**
 * The payload as the receiver may read it (ADEV-1613, rule R9 of docs/specs/PROJECT_MEMBERSHIP.md).
 * Call it where the payload leaves. `receiverId` is whose server it goes to: the user who owns the
 * run, or the agent for its own endpoint. An address they may not see is left out.
 */
export async function payloadForReceiver(
  receiverId: string | null,
  payload: TaskAssignmentWebhookPayload,
): Promise<TaskAssignmentWebhookPayload> {
  const { creator, comment, comments } = payload
  // Only the people, placed by the task: the payload itself names just the first of its lists.
  // A comment Astrid wrote says 'Unknown' here, which would make it look like a person's.
  const people = {
    creator,
    comment,
    comments: comments?.map(each => (each.authorId ? each : { ...each, authorName: null })),
  }
  const shown = await hideProjectAddresses(receiverId ?? '', people, { taskId: payload.task.id })
  if (shown === people) return payload
  return {
    ...payload,
    creator: shown.creator,
    comment: shown.comment,
    comments: shown.comments?.map((each, index) => ({ ...each, authorName: each.authorName ?? comments![index].authorName })),
  }
}
