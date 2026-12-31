/**
 * The people in an agent's webhook, as whoever receives it may see them (ADEV-1600).
 *
 * A webhook belongs to one reader: the person whose server runs the agent, or the agent itself when
 * it has an endpoint of its own. Either can be on one list of a project and not in the project, and
 * then reads names, never addresses (rule R9 of docs/specs/PROJECT_MEMBERSHIP.md). So the people are
 * built once per receiver, from the rows as `hideProjectAddresses` leaves them. So is the list: a task
 * on two lists is announced on one its receiver can open (ADEV-1623).
 */
import { buildAgentContextInstructions } from '@/lib/ai/prompt-trust'
import { goalsOfFirstList } from '@/lib/goals-guardrails'
import { listsShownTo } from '@/lib/hidden-task-lists'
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
  id: string
  creatorId: string | null
  creator: Person | null
  lists: ReadonlyArray<{ id: string }>
  comments?: CommentRow[]
}

interface ListRow {
  id: string
  name: string
  description: string | null
  githubRepositoryId: string | null
  project?: { goalsAndGuardrails?: unknown } | null
}

type Payload = TaskAssignmentWebhookPayload

/**
 * `payload` for one receiver: the people, and the list with its instructions. `instructions` is what
 * the agent is told beside the list's own description, given the list's repository.
 */
export async function webhookPayloadFor(
  readerId: string | null,
  payload: Omit<Payload, 'list' | 'creator' | 'comment' | 'comments' | 'task' | 'mcp'> & {
    task: Omit<Payload['task'], 'listId'>
    mcp: Omit<Payload['mcp'], 'contextInstructions'>
  },
  task: Omit<TaskRow, 'lists'> & { lists: ReadonlyArray<ListRow> },
  instructions: (repository: string | null) => string,
  newComment?: CommentRow,
): Promise<Payload> {
  const [people, lists] = await Promise.all([webhookPeople(readerId, task, newComment), listsShownTo(readerId ?? '', task.lists)])
  const list = lists.at(0)
  return {
    ...payload,
    task: { ...payload.task, listId: list?.id || '' },
    list: {
      id: list?.id || '',
      name: list?.name || 'Unknown List',
      description: list?.description || undefined,
      githubRepositoryId: list?.githubRepositoryId || undefined,
    },
    mcp: {
      ...payload.mcp,
      contextInstructions: buildAgentContextInstructions(
        list?.description, instructions(list?.githubRepositoryId ?? null), goalsOfFirstList({ lists }),
      ),
    },
    ...people,
  }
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
  const { creator, comments, comment } = await hideProjectAddresses(readerId ?? '', {
    id: task.id, listIds: task.lists.map(list => list.id), creator: task.creator, comments: task.comments, comment: newComment,
  })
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
