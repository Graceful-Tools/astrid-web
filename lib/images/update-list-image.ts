import { getPrisma8 } from '@/lib/prisma8'
import type { ListCondition } from '@/lib/prisma8-access'
import type { Models } from '@/lib/prisma8-shapes'
import { prisma8Transaction, type Prisma8Transaction } from '@/lib/prisma8-transaction'

export class ListImageClaimError extends Error {
  constructor() {
    super('Generated image is already attached to another list')
    this.name = 'ListImageClaimError'
  }
}

interface UpdateListImageInput<T> {
  listId: string
  previousImageUrl: string | null
  nextImageUrl: string | null | undefined
  userId: string
  /** Runs inside the transaction; `options` are that transaction's. */
  update: (tx: Prisma8Transaction) => Promise<T>
  options?: { timeout: number }
}

function isStoredGeneratedImageUrl(imageUrl: string): boolean {
  try {
    return /\/uploads\/[^/]+\/generated-[0-9a-f-]{36}\.[a-z0-9]+$/i.test(
      new URL(imageUrl).pathname,
    )
  } catch {
    return false
  }
}

const findImage = (models: Models, blobUrl: string) =>
  models.SecureFile.where({ blobUrl }).select('id', 'uploadedBy', 'attachTarget', 'listId').first()

/**
 * Keep generated-image ownership and the list update atomic. The sweep uses a
 * conditional delete on listId=null, so either this claim wins or the update
 * fails before a list can point at a deleted blob.
 */
export async function updateListWithImageOwnership<T>({
  listId,
  nextImageUrl,
  userId,
  update,
  options,
}: UpdateListImageInput<T>): Promise<T> {
  if (nextImageUrl === undefined) {
    return prisma8Transaction(update, options)
  }

  return prisma8Transaction(async tx => {
    const { SecureFile, TaskList } = tx.orm.public
    const currentList = await TaskList.where({ id: listId }).select('imageUrl').forUpdate().first()
    if (currentList?.imageUrl === nextImageUrl) {
      return update(tx)
    }

    const generatedImage = nextImageUrl ? await findImage(tx.orm.public, nextImageUrl) : null

    if (nextImageUrl && !generatedImage && isStoredGeneratedImageUrl(nextImageUrl)) {
      throw new ListImageClaimError()
    }
    if (
      generatedImage?.attachTarget === 'list-image' &&
      (generatedImage.uploadedBy !== userId ||
        (generatedImage.listId !== null && generatedImage.listId !== listId))
    ) {
      throw new ListImageClaimError()
    }

    const claimedId = generatedImage?.attachTarget === 'list-image' ? generatedImage.id : null
    if (claimedId) {
      const claimed = await SecureFile
        .where({ id: claimedId })
        .where((file, { fns }) => fns.or(file.listId.isNull(), file.listId.eq(listId)))
        .updateAndCount({ listId })
      if (claimed === 0) throw new ListImageClaimError()
    }

    const updated = await update(tx)

    const attached = SecureFile.where({ listId, attachTarget: 'list-image' })
    await (claimedId ? attached.where(file => file.id.neq(claimedId)) : attached).updateAndCount({ listId: null })

    return updated
  }, options)
}

/** `create` writes the list with the models it is given, so that the claim and the list are one write. */
export async function createListWithImageOwnership<T extends { id: string }>(
  imageUrl: string | null | undefined,
  userId: string,
  create: (models: Models) => Promise<T>,
): Promise<T> {
  const db = await getPrisma8()
  if (!imageUrl || !isStoredGeneratedImageUrl(imageUrl)) {
    return create(db.orm.public)
  }

  const generatedImage = await findImage(db.orm.public, imageUrl)
  if (
    !generatedImage ||
    generatedImage.attachTarget !== 'list-image' ||
    generatedImage.uploadedBy !== userId ||
    generatedImage.listId !== null
  ) {
    throw new ListImageClaimError()
  }

  return prisma8Transaction(async tx => {
    const list = await create(tx.orm.public)
    const claimed = await tx.orm.public.SecureFile
      .where({ id: generatedImage.id, listId: null })
      .updateAndCount({ listId: list.id })
    if (claimed === 0) throw new ListImageClaimError()
    return list
  })
}

/** Delete a list, and let go of its picture first: deleting the list would delete the file's row. */
export async function deleteListWithImageRelease(listId: string): Promise<void> {
  await prisma8Transaction(async tx => {
    const { SecureFile, TaskList } = tx.orm.public
    await TaskList.where({ id: listId }).select('id').forUpdate().first()
    await SecureFile.where({ listId, attachTarget: 'list-image' }).updateAndCount({ listId: null })
    const deleted = await TaskList.where({ id: listId }).select('id').deleteFirst()
    if (!deleted) throw new Error(`List ${listId} was already deleted`)
  })
}

/** Every list `condition` matches. Answers with how many there were. */
export async function deleteListsWithImageRelease(condition: ListCondition): Promise<number> {
  return prisma8Transaction(async tx => {
    const { SecureFile, TaskList } = tx.orm.public
    // A list that stopped matching while this waited for its row is not among the locked ones.
    const locked = await TaskList.where(condition).select('id').forUpdate().all()
    if (locked.length === 0) return 0
    const listIds = locked.map(list => list.id)
    await SecureFile
      .where({ attachTarget: 'list-image' }).where(file => file.listId.in(listIds)).updateAndCount({ listId: null })
    return TaskList.where(list => list.id.in(listIds)).deleteAndCount()
  })
}
