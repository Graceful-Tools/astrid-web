import type { Prisma } from '@prisma/client'
import { brandListCaption } from './brand/copy'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { prisma } from "./prisma"
import { getConsistentDefaultImage } from "./default-images"
import { toggleFavorite } from "./favorites"
import { createLogger } from '@/lib/logger'

const log = createLogger('default-lists')

/** What every default saved filter starts from: this person's tasks, whatever their date or list. */
const defaultFilter = (userId: string) => ({
  ownerId: userId,
  isVirtual: true,
  defaultAssigneeId: userId,
  defaultDueDate: "none",
  filterCompletion: "default",
  filterDueDate: "all",
  filterAssignee: "current_user",
  filterPriority: "all",
  filterInLists: "dont_filter",
  sortBy: "auto",
})

/** The saved filters we make for people, by `virtualListType`. */
const DEFAULT_LISTS = {
  "today": (userId: string) => ({
    ...defaultFilter(userId),
    name: "Today",
    description: "tasks due today",
    defaultDueDate: "today",
    filterDueDate: "today",
    color: DEFAULT_LIST_COLOR
  }),
  "not-in-list": (userId: string) => ({
    ...defaultFilter(userId),
    name: "Not in a List",
    description: "tasks without a list",
    filterInLists: "not_in_list",
    color: "#6b7280"
  }),
  "assigned": (userId: string) => ({
    ...defaultFilter(userId),
    name: "I've Assigned",
    description: "tasks you've assigned to others",
    defaultAssigneeId: null,
    filterAssignee: "not_current_user",
    filterAssignedBy: "current_user",
    color: "#f59e0b"
  }),
  // Only for people who use agents (services/assigned-to-me-filter.service.ts, ADEV-1743).
  "assigned-to-me": (userId: string) => ({
    ...defaultFilter(userId),
    name: "Assigned to Me",
    description: "tasks other people and agents assigned to you",
    filterAssignedBy: "not_current_user",
    color: "#10b981"
  }),
} satisfies Record<string, (userId: string) => Prisma.TaskListUncheckedCreateInput>

export type DefaultListType = keyof typeof DEFAULT_LISTS

/** The ones every new account starts with. */
export const STARTER_LISTS: readonly DefaultListType[] = ["today", "not-in-list", "assigned"]

/** Create one default saved filter: brand caption, consistent image, favourited. The caller announces it. */
export async function createDefaultList(userId: string, type: DefaultListType, db: Prisma.TransactionClient = prisma) {
  const data = DEFAULT_LISTS[type](userId)
  // A brand may caption its starter lists in its own voice. Applied here rather
  // than in the literals above so an override is per-field: a partner can rename
  // "I've Assigned" without also having to restate its description.
  // Task 97208a72.
  const caption = brandListCaption(type)
  const list = await db.taskList.create({
    data: {
      ...data,
      virtualListType: type,
      name: caption?.name?.trim() || data.name,
      description: caption?.description?.trim() || data.description,
    }
  })

  // Assign consistent default image based on list ID
  const consistentImage = getConsistentDefaultImage(list.id)
  await db.taskList.update({
    where: { id: list.id },
    data: { imageUrl: consistentImage.filename }
  })

  // Favorite this default list for the user
  await toggleFavorite(userId, list.id, true, db)
  log.info(`[DefaultLists] Created default list "${list.name}" with image ${consistentImage.filename}`)
  return list
}

/**
 * Creates default filter lists for a new user
 * Used by both OAuth signup (auth-config.ts) and credentials signup (signup/route.ts)
 */
export async function createDefaultListsForUser(userId: string) {
  try {
    const createdLists = []
    for (const type of STARTER_LISTS) createdLists.push(await createDefaultList(userId, type))

    log.info(`[DefaultLists] Successfully created ${createdLists.length} default lists for user ${userId}`)
    return createdLists

  } catch (error) {
    log.error({ userId: userId, error }, '[DefaultLists] Error creating default lists for user')
    // Don't fail the user creation process if default lists fail
    throw error
  }
}
