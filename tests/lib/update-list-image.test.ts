import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import {
  createListWithImageOwnership,
  deleteListWithImageRelease,
  deleteListsWithImageRelease,
  ListImageClaimError,
  updateListWithImageOwnership,
} from '@/lib/images/update-list-image'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const GENERATED_URL =
  'https://store.public.blob.vercel-storage.com/uploads/user-1/generated-123e4567-e89b-12d3-a456-426614174000.png'
const GENERATED_FILE = { id: 'file-1', uploadedBy: 'user-1', attachTarget: 'list-image', listId: null }

/** What was written to the files and the list, in the order it was. */
let order: string[]
const inOrder = (name: string, answer: unknown) => () => {
  order.push(name)
  return answer
}

const claims = () => prisma8.calls('SecureFile.updateAndCount')
const saves = () => prisma8.calls('TaskList.updateFirst')

const save = (input: { listId?: string; previousImageUrl: string | null; nextImageUrl: string; userId?: string }) =>
  updateListWithImageOwnership({
    listId: 'list-1',
    userId: 'user-1',
    ...input,
    update: tx => tx.orm.public.TaskList.where({ id: 'list-1' }).updateFirst({ imageUrl: 'https://blob/new' }),
  })

beforeEach(() => {
  order = []
  prisma8.reset()
  prisma8.answer('TaskList.first', { imageUrl: null })
  prisma8.answer('TaskList.updateFirst', inOrder('list', { id: 'list-1' }))
  prisma8.answer('TaskList.create', inOrder('list', { id: 'list-1' }))
  prisma8.answer('TaskList.deleteFirst', inOrder('list', { id: 'list-1' }))
  prisma8.answer('SecureFile.first', null)
  prisma8.answer('SecureFile.updateAndCount', inOrder('file', 1))
})

describe('updateListWithImageOwnership', () => {
  it('claims a generated image before updating the list', async () => {
    prisma8.answer('SecureFile.first', GENERATED_FILE)

    await save({ previousImageUrl: null, nextImageUrl: 'https://blob/new' })

    expect(claims()[0]).toMatchObject({
      where: [{ id: 'file-1' }, { or: [{ listId: { isNull: true } }, { listId: { eq: 'list-1' } }] }],
      args: [{ listId: 'list-1' }],
      inTransaction: true,
    })
    expect(order.slice(0, 2)).toEqual(['file', 'list'])
  })

  it('refuses when another list claimed the image first', async () => {
    prisma8.answer('SecureFile.first', GENERATED_FILE)
    prisma8.answer('SecureFile.updateAndCount', 0)

    await expect(save({ previousImageUrl: null, nextImageUrl: 'https://blob/new' }))
      .rejects.toBeInstanceOf(ListImageClaimError)
    expect(saves()).toEqual([])
  })

  it('claims a generated image in the list creation transaction', async () => {
    prisma8.answer('SecureFile.first', GENERATED_FILE)

    await createListWithImageOwnership(
      GENERATED_URL,
      'user-1',
      models => models.TaskList.create({ name: 'List', ownerId: 'user-1', color: DEFAULT_LIST_COLOR }),
    )

    expect(prisma8.calls('TaskList.create')).toMatchObject([{ inTransaction: true }])
    expect(claims()).toMatchObject([
      { where: [{ id: 'file-1', listId: null }], args: [{ listId: 'list-1' }], inTransaction: true },
    ])
  })

  it('releases every stale image claim after updating the list', async () => {
    await save({ previousImageUrl: 'https://blob/old', nextImageUrl: '/images/default.png' })

    expect(claims()).toMatchObject([
      { where: [{ listId: 'list-1', attachTarget: 'list-image' }], args: [{ listId: null }] },
    ])
    expect(order).toEqual(['list', 'file'])
  })

  it('rejects a generated image owned by another user or list', async () => {
    for (const file of [{ ...GENERATED_FILE, uploadedBy: 'other-user' }, { ...GENERATED_FILE, listId: 'other-list' }]) {
      prisma8.answer('SecureFile.first', file)
      await expect(save({ previousImageUrl: null, nextImageUrl: 'https://blob/new' }))
        .rejects.toBeInstanceOf(ListImageClaimError)
    }
    expect(saves()).toEqual([])
  })

  it('allows a copied list to retain its unchanged shared image', async () => {
    prisma8.answer('TaskList.first', { imageUrl: GENERATED_URL })

    await save({ listId: 'copy-list', previousImageUrl: GENERATED_URL, nextImageUrl: GENERATED_URL, userId: 'copy-owner' })

    expect(prisma8.calls('SecureFile.first')).toEqual([])
    expect(saves()).toHaveLength(1)
  })

  it('rejects a generated blob whose row was concurrently swept', async () => {
    await expect(save({ previousImageUrl: null, nextImageUrl: GENERATED_URL }))
      .rejects.toBeInstanceOf(ListImageClaimError)
    expect(saves()).toEqual([])
  })

  it('keeps only the winning generated image claim', async () => {
    prisma8.answer('SecureFile.first', { ...GENERATED_FILE, id: 'file-new' })

    await save({ previousImageUrl: 'https://blob/stale-snapshot', nextImageUrl: 'https://blob/new' })

    expect(claims().at(-1)).toMatchObject({
      where: [{ listId: 'list-1', attachTarget: 'list-image' }, { id: { neq: 'file-new' } }],
      args: [{ listId: null }],
    })
  })

  it('keeps non-image mutations transactional, on a locked list', async () => {
    await save({ previousImageUrl: 'https://blob/same', nextImageUrl: 'https://blob/same' })

    expect(prisma8.calls('TaskList.first')).toMatchObject([{ lock: 'forUpdate', inTransaction: true }])
    expect(saves()).toMatchObject([{ inTransaction: true }])
  })

  it('releases generated images before deleting their list', async () => {
    await deleteListWithImageRelease('list-1')

    expect(claims()).toMatchObject([
      { where: [{ listId: 'list-1', attachTarget: 'list-image' }], args: [{ listId: null }], inTransaction: true },
    ])
    expect(prisma8.calls('TaskList.deleteFirst')).toMatchObject([{ where: [{ id: 'list-1' }], inTransaction: true }])
    expect(order).toEqual(['file', 'list'])
  })

  it('releases generated images before bulk list deletion, and deletes only the lists it locked', async () => {
    prisma8.answer('TaskList.all', [{ id: 'list-1' }, { id: 'list-2' }])
    prisma8.answer('TaskList.deleteAndCount', inOrder('list', 2))

    const deleted = await deleteListsWithImageRelease((list, { fns }) =>
      fns.and(list.ownerId.eq('user-1'), list.isVirtual.eq(true)))

    expect(deleted).toBe(2)
    expect(prisma8.calls('TaskList.all')).toMatchObject([
      { where: [{ and: [{ ownerId: { eq: 'user-1' } }, { isVirtual: { eq: true } }] }], lock: 'forUpdate' },
    ])
    expect(claims()).toMatchObject([
      { where: [{ attachTarget: 'list-image' }, { listId: { in: ['list-1', 'list-2'] } }], args: [{ listId: null }] },
    ])
    expect(prisma8.calls('TaskList.deleteAndCount')).toMatchObject([{ where: [{ id: { in: ['list-1', 'list-2'] } }] }])
    expect(order).toEqual(['file', 'list'])
  })
})
