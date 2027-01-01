import type { Prisma, Task as TaskRow, Comment as CommentRow, SecureFile as SecureFileRow } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { afterListCreated } from "@/services/list-update.service"
import { createTasksInBulk, type BulkTaskInput } from "@/services/task-bulk-create"
import { getConsistentDefaultImage } from "@/lib/default-images"
import { getTaskCountInclude, getMultipleListTaskCounts } from "@/lib/task-count-utils"
import { canAccessList } from "@/lib/list-member-utils"
import { refuseOthersAgents } from "@/lib/custom-agents/personal-agent"
import { getUserInstallationIds } from "@/lib/public-list-org-access"
import { publicListOrgWhere, canSeePublicList } from "@/lib/public-list-org-scope"
import type { TaskList, Task } from "@/types/task"
import { createLogger } from '@/lib/logger'
import { copyStoredObject, deleteObject } from '@/lib/secure-storage'
import { randomUUID } from 'crypto'
import { invalidatePublicListsCache } from '@/lib/public-lists-cache'
import { safeUserSelect } from '@/lib/user-select'

const log = createLogger('copy-utils')


export interface CopyTaskOptions {
  /** User ID who will own the copied task */
  newOwnerId: string
  /** List ID where the task should be copied to (optional) */
  targetListId?: string
  /** Whether to preserve the due date or clear it */
  preserveDueDate?: boolean
  /** Whether to preserve the assignee or assign to new owner */
  preserveAssignee?: boolean
  /** Whether to assign tasks to the new owner (false = unassigned) */
  assignToUser?: boolean
  /** Whether to copy comments from the original task */
  includeComments?: boolean
}

export interface CopyListOptions {
  /** User ID who will own the copied list */
  newOwnerId: string
  /** Whether to copy all tasks from the list */
  includeTasks?: boolean
  /** Whether to preserve task assignees or assign all to new owner */
  preserveTaskAssignees?: boolean
  /** Whether to assign tasks to the new owner (false = unassigned) */
  assignToUser?: boolean
  /** Custom name for the copied list (otherwise uses "Copy of [original name]") */
  newName?: string
  /** User name for creating proper naming format for public lists */
  newOwnerName?: string
}

type SourceComment = CommentRow & { secureFiles?: SecureFileRow[] }
type SourceTask = TaskRow & { comments: SourceComment[] }

/** Comments oldest first, each with its files in upload order (AWTD-1530). */
const COPY_COMMENTS = {
  orderBy: { createdAt: 'asc' },
  include: { secureFiles: { orderBy: { createdAt: 'asc' } } },
} as const

export interface CopyTaskResult {
  success: boolean
  copiedTask?: Task
  error?: string
}

export interface CopyListResult {
  success: boolean
  copiedList?: TaskList & { tasks?: Task[] }
  copiedTasksCount?: number
  error?: string
}

/**
 * Copy a single task to a new owner/list
 */
export async function copyTask(
  taskId: string,
  options: CopyTaskOptions
): Promise<CopyTaskResult> {
  try {
    // Get the original task with all its data
    const originalTask = await prisma.task.findUnique({
      where: { id: taskId },
      include: {
        comments: options.includeComments ? COPY_COMMENTS : true,
        attachments: true,
        lists: true
      }
    })

    if (!originalTask) {
      return {
        success: false,
        error: "Task not found"
      }
    }

    // Determine assignee based on whether copying to a list or My Tasks only
    let finalAssigneeId: string | null = null

    if (options.targetListId) {
      // Copying to a list: make task unassigned
      finalAssigneeId = null
    } else {
      // No target list specified (My Tasks only): assign to current user
      finalAssigneeId = options.newOwnerId
    }

    // Created through the bulk path (AWTD-1124) so the copy gets what a create
    // means — identifier, reminders, manual sort, live event — and history
    // goes in with it, original authors preserved.
    const comments = options.includeComments
      ? await copyComments(originalTask.comments, options.newOwnerId)
      : undefined
    // Objects copied for comment files; deleted again if the task is never written (AWTD-1530).
    const copiedObjects = (comments ?? []).flatMap(c => (c.files ?? []).map(f => f.blobUrl))
    let created: Awaited<ReturnType<typeof createTasksInBulk>>
    try {
      created = await createTasksInBulk({
        actorId: options.newOwnerId,
        tasks: [{
          ...copyInput(originalTask, {
            targetListId: options.targetListId,
            assigneeId: finalAssigneeId,
            preserveDueDate: options.preserveDueDate,
          }),
          comments,
        }],
      })
    } catch (error) {
      await discardObjects(copiedObjects)
      throw error
    }
    const { tasks, rejected } = created

    if (!tasks[0]) {
      await discardObjects(copiedObjects)
      return { success: false, error: rejected?.[0]?.error ?? "Failed to copy task" }
    }

    return {
      success: true,
      copiedTask: tasks[0] as any as Task
    }

  } catch (error) {
    log.error({ err: error }, "Error copying task:")
    return {
      success: false,
      error: "Failed to copy task"
    }
  }
}

/** A source task as a bulk-create row: what a copy keeps, and what it resets. */
function copyInput(
  originalTask: SourceTask,
  options: {
    targetListId?: string
    assigneeId: string | null
    preserveDueDate?: boolean
  }
): BulkTaskInput {
  return {
    data: {
      title: originalTask.title, // No [copy] suffix
      description: originalTask.description,
      priority: originalTask.priority,
      repeating: originalTask.repeating,
      repeatingData: (originalTask.repeatingData ?? undefined) as Prisma.InputJsonValue | undefined,
      repeatFrom: originalTask.repeatFrom || 'COMPLETION_DATE', // Preserve repeat mode (default to COMPLETION_DATE)
      occurrenceCount: 0, // Reset occurrence count for new task copy
      isPrivate: false, // Copied tasks default to not private (user can change in their list)
      completed: false, // Always start as incomplete
      originalTaskId: originalTask.id, // Track the source
      dueDateTime: options.preserveDueDate ? originalTask.dueDateTime : null,
      assigneeId: options.assigneeId,
    },
    listIds: options.targetListId ? [options.targetListId] : [],
  }
}

type CopiedComment = NonNullable<BulkTaskInput['comments']>[number]

/**
 * A source task's comments as the copy's history (AWTD-1530).
 *
 * System comments (no author) are the source's own history, not the copy's. A comment's files are
 * duplicated in storage, owned by the person copying, so deleting either task leaves the other's
 * files alone. As on iOS (AITD-586) each file gets its own comment, with the text on the first.
 * A file whose object cannot be copied is left out rather than failing the whole copy.
 */
async function copyComments(comments: SourceComment[], copierId: string): Promise<CopiedComment[]> {
  const out: CopiedComment[] = []
  for (const comment of comments) {
    if (comment.authorId === null) continue
    const sources = [...(comment.secureFiles ?? [])].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    const files = await Promise.all(sources.map(file => copyCommentFile(file, copierId)))
    const copied = files.filter((f): f is NonNullable<typeof f> => f !== null)
    if (copied.length === 0) {
      out.push({ content: comment.content, authorId: comment.authorId })
      continue
    }
    copied.forEach((file, i) => {
      out.push({ content: i === 0 ? comment.content : '', authorId: comment.authorId, files: [file] })
    })
  }
  return out
}

/** Best-effort: an object nobody references is waste, not an error the caller can act on. */
async function discardObjects(urls: string[]): Promise<void> {
  const results = await Promise.allSettled(urls.map(url => deleteObject(url)))
  const failed = results.filter(r => r.status === 'rejected').length
  if (failed) log.warn({ failed, total: urls.length }, 'Copy task: could not remove copied comment files after a failed copy')
}

async function copyCommentFile(file: SecureFileRow, copierId: string) {
  const extension = file.originalName.includes('.') ? file.originalName.split('.').pop() : ''
  const pathname = `files/${copierId}/${randomUUID()}${extension ? `.${extension}` : ''}`
  try {
    const object = await copyStoredObject(file.blobUrl, pathname, { contentType: file.mimeType })
    return {
      blobUrl: object.url,
      originalName: file.originalName,
      mimeType: file.mimeType,
      fileSize: file.fileSize,
      uploadedBy: copierId,
      attachTarget: 'message',
    }
  } catch (error) {
    log.warn({ err: error, fileId: file.id }, 'Copy task: a comment file could not be copied; leaving it out')
    return null
  }
}

/**
 * Copy a list with all its tasks and settings
 */
export async function copyListWithTasks(
  listId: string,
  options: CopyListOptions
): Promise<CopyListResult> {
  try {
    // A public list inside an organization is copyable by its members only (ADEV-886). The
    // owner keeps their own list; the caller's routes already gate non-public ones.
    const gate = await prisma.taskList.findFirst({
      where: { id: listId },
      select: { privacy: true, ownerId: true, project: { select: { githubInstallationId: true } } },
    })
    if (
      gate?.privacy === 'PUBLIC' &&
      gate.ownerId !== options.newOwnerId &&
      !canSeePublicList(gate, await getUserInstallationIds(options.newOwnerId))
    ) {
      return { success: false, error: 'List not found' }
    }

    // Increment copy count for the original list (only if it's PUBLIC)
    const bumped = await prisma.taskList.updateMany({
      where: {
        id: listId,
        privacy: 'PUBLIC'
      },
      data: {
        copyCount: {
          increment: 1
        }
      }
    })
    // Cached public pages show copyCount and rank by it (ADEV-1258).
    if (bumped?.count) await invalidatePublicListsCache('PUBLIC', 'PUBLIC')

    // Get the original list with all its data
    const originalList = await prisma.taskList.findUnique({
      where: { id: listId },
      include: {
        tasks: {
          include: {
            comments: true,
            attachments: true
          }
        },
        owner: { select: safeUserSelect },
        listMembers: true,
      }
    })

    if (!originalList) {
      return {
        success: false,
        error: "List not found"
      }
    }

    // Check if user has access to copy this list (public, owner, or shared member)
    if (!canAccessList(originalList, options.newOwnerId)) {
      return {
        success: false,
        error: "Access denied to copy this list"
      }
    }

    // Prepare the new list data
    const newListName = options.newName ||
      (originalList.privacy === "PUBLIC" && options.newOwnerName
        ? `${originalList.name} for ${options.newOwnerName}`
        : `Copy of ${originalList.name}`)

    // Somebody else's personal agent is not carried onto the copier's list (ADEV-1378).
    const keepsDefault = !(await refuseOthersAgents(options.newOwnerId, { ids: [originalList.defaultAssigneeId] }))

    const newListData: any = {
      name: newListName,
      description: originalList.description,
      color: originalList.color,
      privacy: "PRIVATE", // Copied lists are always private initially
      ownerId: options.newOwnerId,
      defaultAssigneeId: options.preserveTaskAssignees ? (keepsDefault ? originalList.defaultAssigneeId : 'unassigned') :
                         (options.assignToUser !== false ? options.newOwnerId : null),
      defaultPriority: originalList.defaultPriority,
      defaultRepeating: originalList.defaultRepeating,
      defaultIsPrivate: originalList.defaultIsPrivate,
      defaultDueDate: originalList.defaultDueDate,
      defaultDueTime: originalList.defaultDueTime,
      // Copy filter settings
      filterCompletion: originalList.filterCompletion,
      filterDueDate: originalList.filterDueDate,
      filterAssignee: originalList.filterAssignee,
      filterAssignedBy: originalList.filterAssignedBy,
      filterRepeating: originalList.filterRepeating,
      filterInLists: originalList.filterInLists,
      filterPriority: originalList.filterPriority,
      sortBy: originalList.sortBy,
      // Don't copy virtual list settings or favorite status
      isVirtual: false,
      isFavorite: false,
      virtualListType: null
    }

    // Create the copied list
    const copiedList = await prisma.taskList.create({
      data: newListData,
      include: {
        owner: { select: safeUserSelect },
        tasks: true
      }
    })

    // Assign consistent default image
    const consistentImage = getConsistentDefaultImage(copiedList.id)
    await prisma.taskList.update({
      where: { id: copiedList.id },
      data: { imageUrl: originalList.imageUrl || consistentImage.filename }
    })
    await afterListCreated({ listId: copiedList.id, actor: { id: options.newOwnerId, name: options.newOwnerName } })

    let copiedTasksCount = 0

    // Copy tasks if requested
    if (options.includeTasks && originalList.tasks.length > 0) {
      log.info(`📝 Copying ${originalList.tasks.length} tasks from original list`)

      // One batch, so the side effects are paid once rather than per task
      // (AWTD-1124). Copied into a list, a task starts unassigned — the rule
      // copyTask applies, whatever preserveTaskAssignees says.
      const { tasks, rejected } = await createTasksInBulk({
        actorId: options.newOwnerId,
        tasks: originalList.tasks.map(originalTask => copyInput(originalTask, {
          targetListId: copiedList.id,
          assigneeId: null,
          preserveDueDate: true,
        })),
      })
      copiedTasksCount = tasks.length
      for (const failure of rejected ?? []) {
        log.error(`❌ Failed to copy task: ${originalList.tasks[failure.index]?.title} - ${failure.error}`)
      }

      log.info(`📝 Total tasks copied: ${copiedTasksCount}`)
    } else {
      log.info(`📝 No tasks to copy (includeTasks: ${options.includeTasks}, task count: ${originalList.tasks.length})`)
    }

    // Fetch the final list with all its tasks and their list associations
    const finalList = await prisma.taskList.findUnique({
      where: { id: copiedList.id },
      include: {
        owner: { select: safeUserSelect },
        tasks: {
          include: {
            lists: true,
            assignee: { select: safeUserSelect },
            creator: { select: safeUserSelect }
          }
        },
        listMembers: {
          include: {
            user: { select: safeUserSelect }
          }
        }
      }
    })

    return {
      success: true,
      copiedList: finalList as any as TaskList,
      copiedTasksCount
    }

  } catch (error) {
    log.error({ err: error }, "Error copying list:")
    return {
      success: false,
      error: "Failed to copy list"
    }
  }
}

/**
 * Get popular public lists (most copied)
 */
export async function getPopularPublicLists(
  limit: number = 10,
  options?: { ownerId?: string | null, viewerId?: string | null }
) {
  try {
    const where: any = {
      privacy: "PUBLIC",
      isVirtual: false // Exclude virtual lists
    }

    if (options?.ownerId) {
      where.ownerId = options.ownerId
    }

    // An organization's public list is shared within it only (ADEV-886). No viewer means
    // no organizations, so the narrowest answer rather than every list.
    where.AND = [publicListOrgWhere(await getUserInstallationIds(options?.viewerId))]

    const publicLists = await prisma.taskList.findMany({
      where,
      include: {
        owner: {
          select: {
            id: true,
            name: true,
            email: true
          }
        },
        ...getTaskCountInclude({
          includePrivate: true, // Include all tasks for accurate list size representation
          includeCompleted: true,
          isPublicContext: false
        })
      },
      orderBy: [
        { copyCount: "desc" },
        { createdAt: "desc" }
      ],
      take: limit
    })

    // Get accurate task counts for all lists
    const listIds = publicLists.map(list => list.id)
    const accurateTaskCounts = await getMultipleListTaskCounts(listIds, {
      includePrivate: true,  // Include private tasks for accurate list size representation
      includeCompleted: false, // Only incomplete tasks for sidebar display
      isPublicContext: false  // Don't apply public context restrictions
    })

    // Update the _count.tasks with accurate counts
    const listsWithAccurateCounts = publicLists.map(list => ({
      ...list,
      _count: {
        ...list._count,
        tasks: accurateTaskCounts[list.id] || 0
      }
    }))

    return listsWithAccurateCounts
  } catch (error) {
    log.error({ err: error }, "Error fetching popular public lists:")
    return []
  }
}

/**
 * Get recent public lists
 */
export async function getRecentPublicLists(
  limit: number = 10,
  options?: { ownerId?: string | null, viewerId?: string | null }
) {
  try {
    const where: any = {
      privacy: "PUBLIC",
      isVirtual: false // Exclude virtual lists
    }

    if (options?.ownerId) {
      where.ownerId = options.ownerId
    }

    // An organization's public list is shared within it only (ADEV-886). No viewer means
    // no organizations, so the narrowest answer rather than every list.
    where.AND = [publicListOrgWhere(await getUserInstallationIds(options?.viewerId))]

    const publicLists = await prisma.taskList.findMany({
      where,
      include: {
        owner: {
          select: {
            id: true,
            name: true,
            email: true
          }
        },
        ...getTaskCountInclude({
          includePrivate: true, // Include all tasks for accurate list size representation
          includeCompleted: true,
          isPublicContext: false
        })
      },
      orderBy: { createdAt: "desc" },
      take: limit
    })

    // Get accurate task counts for all lists (incomplete only for display)
    const listIds = publicLists.map(list => list.id)
    const accurateTaskCounts = await getMultipleListTaskCounts(listIds, {
      includePrivate: true,  // Include private tasks for accurate list size representation
      includeCompleted: false, // Only incomplete tasks for sidebar display
      isPublicContext: false  // Don't apply public context restrictions
    })

    // Update the _count.tasks with accurate counts
    const listsWithAccurateCounts = publicLists.map(list => ({
      ...list,
      _count: {
        ...list._count,
        tasks: accurateTaskCounts[list.id] || 0
      }
    }))

    return listsWithAccurateCounts
  } catch (error) {
    log.error({ err: error }, "Error fetching recent public lists:")
    return []
  }
}

/**
 * Search public lists by name/description/creator
 */
export async function searchPublicLists(
  query: string,
  limit: number = 20,
  options?: { sortBy?: string | null, ownerId?: string | null, viewerId?: string | null }
) {
  try {
    const where: any = {
      privacy: "PUBLIC",
      isVirtual: false
    }

    // Add owner filter if provided
    if (options?.ownerId) {
      where.ownerId = options.ownerId
    }

    // An organization's public list is shared within it only (ADEV-886). No viewer means
    // no organizations, so the narrowest answer rather than every list.
    where.AND = [publicListOrgWhere(await getUserInstallationIds(options?.viewerId))]

    // Add search conditions
    where.OR = [
      {
        name: {
          contains: query,
          mode: "insensitive"
            }
          },
          {
            description: {
              contains: query,
              mode: "insensitive"
            }
          },
          {
            owner: {
              OR: [
                {
                  name: {
                    contains: query,
                    mode: "insensitive"
                  }
                },
                {
                  email: {
                    contains: query,
                    mode: "insensitive"
                  }
                }
              ]
            }
          }
        ]

    const publicLists = await prisma.taskList.findMany({
      where,
      include: {
        owner: {
          select: {
            id: true,
            name: true,
            email: true
          }
        },
        ...getTaskCountInclude({
          includePrivate: true, // Include all tasks for accurate list size representation
          includeCompleted: true,
          isPublicContext: false
        })
      },
      orderBy: options?.sortBy === 'copyCount'
        ? [{ copyCount: "desc" }, { createdAt: "desc" }]
        : [{ createdAt: "desc" }],
      take: limit
    })

    // Get accurate task counts for all lists
    const listIds = publicLists.map(list => list.id)
    const accurateTaskCounts = await getMultipleListTaskCounts(listIds, {
      includePrivate: true,  // Include private tasks for accurate list size representation
      includeCompleted: false, // Only incomplete tasks for sidebar display
      isPublicContext: false  // Don't apply public context restrictions
    })

    // Update the _count.tasks with accurate counts
    const listsWithAccurateCounts = publicLists.map(list => ({
      ...list,
      _count: {
        ...list._count,
        tasks: accurateTaskCounts[list.id] || 0
      }
    }))

    return listsWithAccurateCounts
  } catch (error) {
    log.error({ err: error }, "Error searching public lists:")
    return []
  }
}

/**
 * Get detailed preview of a public list including sample tasks
 */
export async function getPublicListPreview(listId: string, viewerId?: string | null) {
  try {
    const list = await prisma.taskList.findFirst({
      where: {
        id: listId,
        privacy: "PUBLIC",
        AND: [publicListOrgWhere(await getUserInstallationIds(viewerId))],
      },
      include: {
        owner: {
          select: {
            id: true,
            name: true,
            email: true
          }
        },
        tasks: {
          take: 10, // Show first 10 tasks as preview
          orderBy: {
            createdAt: "asc"
          },
          select: {
            id: true,
            title: true,
            description: true,
            priority: true,
            completed: true,
            dueDateTime: true,
            createdAt: true
          }
        },
        ...getTaskCountInclude({
          includePrivate: true, // Include all tasks for accurate list size representation
          includeCompleted: true,
          isPublicContext: false
        })
      }
    })

    return list
  } catch (error) {
    log.error({ err: error }, "Error fetching public list preview:")
    return null
  }
}