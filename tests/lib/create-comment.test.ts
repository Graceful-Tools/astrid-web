import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  associateFileWithComment,
  createCommentIdempotently,
} from '@/lib/comments/create-comment'
import { duplicateError, prisma8 } from '../helpers/fake-prisma8'

const createArgs = {
  taskId: 'task-1',
  authorId: 'user-1',
  clientRequestId: 'request-12345678',
  data: { content: 'Hello', type: 'TEXT' as const },
}
const comment = (id = 'comment-1') => ({ id, taskId: 'task-1', authorId: 'user-1', author: {} })

beforeEach(() => prisma8.reset())

describe('createCommentIdempotently', () => {
  it('returns an existing comment without creating a duplicate', async () => {
    prisma8.answer('Comment.first', comment())

    const result = await createCommentIdempotently(createArgs)

    expect(result.kind).toBe('existing')
    expect(prisma8.calls('Comment.create')).toEqual([])
  })

  it('creates a comment with the normalized idempotency key', async () => {
    prisma8.answer('Comment.first', null)
    prisma8.answer('Comment.create', comment())

    const result = await createCommentIdempotently({
      ...createArgs,
      clientRequestId: '  request-12345678  ',
    })

    expect(result.kind).toBe('created')
    const [created] = prisma8.calls('Comment.create')
    expect(created.args).toEqual([{
      content: 'Hello',
      type: 'TEXT',
      taskId: 'task-1',
      authorId: 'user-1',
      clientRequestId: 'request-12345678',
    }])
    expect(Object.keys(created.include ?? {})).toEqual(['author', 'secureFiles'])
  })

  it('returns the winning comment after a concurrent retry', async () => {
    prisma8.answer('Comment.first', () => prisma8.calls('Comment.first').length > 1 ? comment('winner') : null)
    prisma8.answer('Comment.create', () => { throw duplicateError() })

    const result = await createCommentIdempotently(createArgs)

    expect(result).toMatchObject({ kind: 'existing', comment: { id: 'winner' } })
  })
})

describe('associateFileWithComment', () => {
  it('links an authorized file and returns the refreshed route shape', async () => {
    const file = { id: 'file-1', uploadedBy: 'user-1', chatMessage: null }
    prisma8.answer('SecureFile.first', file)
    prisma8.answer('SecureFile.updateFirst', file)
    prisma8.answer('Comment.first', comment())
    const canLink = vi.fn().mockResolvedValue(true)

    const result = await associateFileWithComment({
      fileId: 'file-1',
      commentId: 'comment-1',
      canLink,
    })

    expect(canLink).toHaveBeenCalledWith(file)
    expect(prisma8.calls('SecureFile.updateFirst')).toMatchObject([
      { where: [{ id: 'file-1' }], args: [{ commentId: 'comment-1' }] },
    ])
    expect(result).toMatchObject({ id: 'comment-1' })
  })

  it('does not link a file rejected by the route-specific access rule', async () => {
    prisma8.answer('SecureFile.first', { id: 'file-1', uploadedBy: 'other-user', chatMessage: null })

    const result = await associateFileWithComment({
      fileId: 'file-1',
      commentId: 'comment-1',
      canLink: () => false,
    })

    expect(result).toBeNull()
    expect(prisma8.calls('SecureFile.updateFirst')).toEqual([])
  })
})
