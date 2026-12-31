/**
 * The people in an agent's webhook, as whoever receives it may see them (ADEV-1600).
 *
 * A webhook belongs to one reader: the person whose server runs the agent, or the agent itself when
 * it has an endpoint of its own. Either can be on one list of a project and not in the project, and
 * then reads names, never addresses (rule R9 of docs/specs/PROJECT_MEMBERSHIP.md). So the people are
 * built once per receiver, from the rows as `hideProjectAddresses` leaves them.
 */
import { hideProjectAddresses } from '@/lib/project-addresses'
import type { TaskAssignmentWebhookPayload } from './types'

interface Person {
  id: string
  name: string | null
  /** Missing once it has been hidden. */
  email?: string
}

interface CommentRow {
  id: string
  content: string
  createdAt: Date
  author: Person | null
}

interface TaskRow {
  creatorId: string | null
  creator: Person | null
  lists: ReadonlyArray<{ id: string }>
  comments?: CommentRow[]
}

const payloadComment = ({ id, content, author, createdAt }: CommentRow) => ({
  id,
  content,
  authorName: author?.name || author?.email || 'Unknown',
  authorId: author?.id || null,
  createdAt: createdAt.toISOString(),
})

/** `readerId` null: nobody can be named as the receiver, so it is told what a stranger would be. */
export async function webhookPeople(
  readerId: string | null,
  task: TaskRow,
  newComment?: CommentRow,
): Promise<Pick<TaskAssignmentWebhookPayload, 'creator' | 'comment' | 'comments'>> {
  const { creator, comments, comment } = await hideProjectAddresses(
    readerId ?? '',
    { creator: task.creator, comments: task.comments, comment: newComment },
    { listIds: task.lists.map(list => list.id) },
  )
  // An address that is hidden is left out. Only a creator who is gone gets the stand-in.
  const email = creator ? creator.email : 'deleted@user.com'
  return {
    creator: {
      id: creator?.id || task.creatorId,
      name: creator?.name || 'Deleted User',
      ...(email ? { email } : {}),
    },
    ...(comment
      ? { comment: { ...payloadComment(comment), authorName: comment.author?.name || 'Deleted User' } }
      : {}),
    comments: comments?.map(payloadComment),
  }
}
