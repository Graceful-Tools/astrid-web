import {
  findCommentByClientRequestId,
  isDuplicateClientRequestId,
  parseClientRequestId,
} from '@/lib/comment-idempotency'
import { getPrisma8 } from '@/lib/prisma8'
import { commentWithAuthor, type CommentWithAuthor } from '@/lib/prisma8-shapes'

export type CreateCommentResult =
  | { kind: 'created'; comment: CommentWithAuthor }
  | { kind: 'existing'; comment: CommentWithAuthor }
  | { kind: 'invalid'; error: string }
  | { kind: 'conflict'; error: string }

export async function createCommentIdempotently(args: {
  taskId: string
  authorId: string
  clientRequestId: unknown
  data: {
    content: string
    type: CommentWithAuthor['type']
    parentCommentId?: string | null
    createdAt?: Date
  }
}): Promise<CreateCommentResult> {
  const parsed = parseClientRequestId(args.clientRequestId)
  if (!parsed.ok) return { kind: 'invalid', error: parsed.error }

  const { taskId, authorId } = args
  const clientRequestId = parsed.clientRequestId
  if (clientRequestId) {
    const existing = await findCommentByClientRequestId({ clientRequestId, taskId, authorId })
    if (existing) return { kind: 'existing', comment: existing }
  }

  const db = await getPrisma8()
  try {
    const comment = await commentWithAuthor(db.orm.public)
      .create({ ...args.data, taskId, authorId, clientRequestId })
    return { kind: 'created', comment }
  } catch (error) {
    if (!clientRequestId || !isDuplicateClientRequestId(error)) throw error

    const existing = await findCommentByClientRequestId({ clientRequestId, taskId, authorId })
    if (existing) return { kind: 'existing', comment: existing }
    return {
      kind: 'conflict',
      error: 'clientRequestId already used by another request',
    }
  }
}

export interface LinkableCommentFile {
  id: string
  uploadedBy: string
  chatMessage: { channelId: string } | null
}

export async function associateFileWithComment(args: {
  fileId: string
  commentId: string
  canLink: (file: LinkableCommentFile) => boolean | Promise<boolean>
}): Promise<CommentWithAuthor | null> {
  const db = await getPrisma8()
  const file = await db.orm.public.SecureFile
    .where({ id: args.fileId })
    .select('id', 'uploadedBy')
    .include('chatMessage', message => message.select('channelId'))
    .first()
  if (!file || !(await args.canLink(file))) return null

  const linked = await db.orm.public.SecureFile
    .where({ id: args.fileId })
    .updateFirst({ commentId: args.commentId })
  if (!linked) return null
  return commentWithAuthor(db.orm.public).where({ id: args.commentId }).first()
}
