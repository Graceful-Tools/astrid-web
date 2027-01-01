/**
 * Task Comments API v1
 *
 * GET /api/v1/tasks/:id/comments - List all comments for a task
 * POST /api/v1/tasks/:id/comments - Create a new comment on a task
 */

import { NextResponse } from 'next/server'
import { resolveTaskIdOrIdentifier } from '@/lib/task-identifier'
import {
  isV1CommentType,
  V1_COMMENT_TYPE_VALUES,
  type V1CommentCreateRequest,
} from '@/lib/api-contracts/v1-request-shapes'
import { getDeprecationWarning } from '@/lib/api-auth-middleware'
import { prisma } from '@/lib/prisma'
import { trackEventFromRequest, AnalyticsEventType } from '@/lib/analytics-events'
import { withAuth } from '@/lib/api-auth-wrapper'
import { resolveAgentAuthor, validateMcpAgentSelection } from '@/lib/ai-agent-author'
import { nameCommentAgents } from '@/lib/custom-agents/agent-names'
import { createLogger } from '@/lib/logger'
import { hideProjectAddresses } from '@/lib/project-addresses'
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { canSeePublicList } from '@/lib/public-list-org-scope'
import { userCanAccessTask } from "@/services/task.service"
import { TASK_ACCESS_PROJECT } from "@/services/task-access"
import { createCommentWithSideEffects } from "@/services/comment.service"
import { TASK_COMMENTS_LIST_LIMIT } from "@/lib/task-query-utils"

const log = createLogger('v1.tasks.comments')

const listSelection = {
  id: true,
  name: true,
  ownerId: true,
  privacy: true,
  publicListType: true,
  // The project's people, and the organization a public list belongs to (ADEV-886).
  project: TASK_ACCESS_PROJECT,
  createdAt: true,
  updatedAt: true,
  owner: {
    select: { id: true, email: true, name: true, image: true },
  },
  listMembers: {
    select: {
      userId: true,
      role: true,
      user: { select: { id: true, email: true, name: true, image: true } },
    },
  },
} as const

const taskAccessInclude = {
  lists: { select: listSelection },
} as const

/**
 * The shared rule — services/task.service.ts (task 017a569a, slice 4).
 *
 * Kept as a named local wrapper rather than inlining the call at both sites,
 * because the name is what makes the two conditions below readable:
 * `hasStandardAccess && !isPublicTask` says more than the predicate would.
 *
 * The null guard stays here. userCanAccessTask takes a task, and this route
 * reaches its call sites with one already checked for existence; keeping the
 * `!task` case local means the shared predicate does not have to pretend a
 * missing task is an access question.
 *
 * PUBLIC-list handling deliberately does NOT move into the service — see
 * taskIsInPublicList below. The caller decides whether public access applies;
 * the service only answers membership.
 */
function userHasStandardTaskAccess(task: any, userId: string): boolean {
  if (!task) return false
  return userCanAccessTask(task, userId)
}

/** A public list the caller may see: personal, or inside one of their organizations (ADEV-1256). */
function taskIsInPublicList(task: any, installationIds: number[]): boolean {
  return (task.lists || []).some(
    (list: any) => list.privacy === 'PUBLIC' && canSeePublicList(list, installationIds)
  )
}

function taskIsInCollaborativePublicList(task: any, installationIds: number[]): boolean {
  return (task.lists || []).some(
    (list: any) =>
      list.privacy === 'PUBLIC' &&
      list.publicListType === 'collaborative' &&
      canSeePublicList(list, installationIds)
  )
}

type RouteContext = { params: Promise<{ id: string }> }

/**
 * GET /api/v1/tasks/:id/comments
 * Get all comments for a task
 */
export const GET = withAuth<RouteContext>(
  { scopes: ['comments:read'], tag: 'v1.tasks.comments' },
  async (_req, auth, { params }) => {
    const { id: rawId } = await params

    // Identifiers are accepted wherever a task id is (AWTD-1016).
    const taskId = await resolveTaskIdOrIdentifier(rawId)
    if (!taskId) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }

    const task = await prisma.task.findUnique({
      where: { id: taskId },
      include: taskAccessInclude,
    })

    if (!task) {
      return NextResponse.json(
        { error: 'Task not found or access denied' },
        { status: 404 }
      )
    }

    const hasStandardAccess = userHasStandardTaskAccess(task, auth.userId)
    const isPublicTask = taskIsInPublicList(task, await getUserInstallationIds(auth.userId))

    if (!hasStandardAccess && !isPublicTask) {
      return NextResponse.json(
        { error: 'Task not found or access denied' },
        { status: 404 }
      )
    }

    // Bounded: newest TASK_COMMENTS_LIST_LIMIT, fetched newest-first and
    // flipped back to the ascending order every client expects. An unbounded
    // listing of a runaway task (136k comments) exceeded Vercel's response cap
    // and answered an HTML 500 that no handler of ours ever saw.
    const newestFirst = await prisma.comment.findMany({
      where: { taskId },
      include: {
        author: {
          select: { id: true, name: true, email: true, image: true, isAIAgent: true }
        },
        secureFiles: {
          select: {
            id: true,
            originalName: true,
            mimeType: true,
            fileSize: true,
            createdAt: true
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      take: TASK_COMMENTS_LIST_LIMIT,
    })
    const comments = await nameCommentAgents([...newestFirst].reverse(), task.lists.map(list => list.id))

    // A short page IS the whole collection; only a full page is worth the
    // count query that tells the client how much it did not get.
    const total = newestFirst.length < TASK_COMMENTS_LIST_LIMIT
      ? newestFirst.length
      : await prisma.comment.count({ where: { taskId } })
    const truncated = total > comments.length

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        comments: await hideProjectAddresses(auth.userId, comments, { taskId }),
        meta: {
          total,
          truncated,
          taskId,
          apiVersion: 'v1',
          authSource: auth.source,
        },
      },
      { headers }
    )
  }
)

/**
 * POST /api/v1/tasks/:id/comments
 * Create a new comment on a task
 *
 * Body: { content, type?, fileId?, parentCommentId?, aiAgentId?, createdAt? }
 */
export const POST = withAuth<RouteContext>(
  { scopes: ['comments:write'], tag: 'v1.tasks.comments' },
  async (req, auth, { params }) => {
    const { id: rawId } = await params
    const taskId = await resolveTaskIdOrIdentifier(rawId)
    if (!taskId) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }
    const body: V1CommentCreateRequest = await req.json()

    // NOTE (task 87e19910): this route is STRICTER than its two siblings.
    // Legacy POST /api/tasks/:id/comments and POST /api/v1/chat/.../messages
    // both accept an attachment-only body with `content` absent; only this
    // one demands the key be present and a string, so `{ fileId }` alone 400s
    // here and succeeds there.
    //
    // Deliberately left as-is rather than aligned. No client trips it: iOS
    // types `content` as a non-optional String in CreateCommentOutboxPayload
    // and always sends it, empty string included. Relaxing validation with no
    // caller asking is a behaviour change bought for nothing — but the
    // divergence is worth a name, because the next person to read the
    // interface will assume all three agree.
    if (typeof body.content !== 'string') {
      return NextResponse.json(
        { error: 'content must be a string' },
        { status: 400 }
      )
    }

    if (!body.content?.trim() && !body.fileId) {
      return NextResponse.json(
        { error: 'Content or file attachment is required' },
        { status: 400 }
      )
    }

    const agentSelectionError = validateMcpAgentSelection(auth, body.aiAgentId)
    if (agentSelectionError) return NextResponse.json({ error: agentSelectionError }, { status: 400 })

    // `type` lands in a Postgres enum column. Unvalidated, an unknown label
    // reached the Prisma driver and surfaced as a 500 — the caller deserves a
    // 400 that names the accepted values, and the enum is case-sensitive, so
    // "text" fails exactly like a typo. Second instance of this shape after
    // POST /api/v1/lists `privacy`. (Task 87e19910.)
    if (body.type !== undefined && !isV1CommentType(body.type)) {
      return NextResponse.json(
        { error: `type must be one of: ${V1_COMMENT_TYPE_VALUES.join(', ')}` },
        { status: 400 }
      )
    }

    // Extra fields beyond standard taskAccessInclude — needed by the post-comment
    // side-effects helper to route AI agent triggers and workflow detection.
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      include: {
        lists: {
          select: {
            ...listSelection,
            githubRepositoryId: true,
            aiAgentConfiguredBy: true,
          },
        },
        assignee: {
          select: { id: true, email: true, name: true, isAIAgent: true, aiAgentType: true }
        },
      },
    })

    if (!task) {
      return NextResponse.json(
        { error: 'Task not found or access denied' },
        { status: 404 }
      )
    }

    const hasStandardAccess = userHasStandardTaskAccess(task, auth.userId)
    const isCollaborativePublic = taskIsInCollaborativePublicList(
      task,
      await getUserInstallationIds(auth.userId)
    )

    if (!hasStandardAccess && !isCollaborativePublic) {
      return NextResponse.json(
        { error: 'Task not found or access denied' },
        { status: 404 }
      )
    }

    // AWTD-878. Shared with the v1 chat message route so the two rules cannot
    // drift — see lib/ai-agent-author.ts for the precedence and the why.
    const author = await resolveAgentAuthor(auth, body.aiAgentId, taskId)
    if (!author.ok) {
      return NextResponse.json({ error: author.error }, { status: 400 })
    }
    const authorId = author.authorId
    if (authorId !== auth.userId) {
      log.info({ agentEmail: author.agentEmail }, 'Posting comment as AI agent')
    }

    // Accept client-provided createdAt for offline-first ordering — comments
    // appear in the order the user submitted, even if uploads finish out of order.
    const createdAt = body.createdAt ? new Date(body.createdAt) : undefined

    const outcome = await createCommentWithSideEffects({
      task: {
        id: task.id,
        identifier: task.identifier,
        title: task.title,
        creatorId: task.creatorId,
        assigneeId: task.assigneeId,
        assignee: task.assignee,
        lists: task.lists,
      },
      authorId,
      content: body.content?.trim() || '',
      type: body.type || 'TEXT',
      parentCommentId: body.parentCommentId || null,
      clientRequestId: body.clientRequestId,
      createdAt,
      ...(body.fileId ? { file: { id: body.fileId, linkerUserId: auth.userId } } : {}),
    })

    if (outcome.kind === 'invalid') {
      return NextResponse.json({ error: outcome.error }, { status: 400 })
    }
    if (outcome.kind === 'conflict') {
      return NextResponse.json({ error: outcome.error }, { status: 409 })
    }

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) headers['X-Deprecation-Warning'] = deprecationWarning

    if (outcome.kind === 'existing') {
      return NextResponse.json(
        {
          comment: await hideProjectAddresses(auth.userId, outcome.comment, { taskId }),
          meta: { apiVersion: 'v1', authSource: auth.source, idempotent: true },
        },
        { status: 200, headers },
      )
    }

    const comment = outcome.comment

    trackEventFromRequest(req, auth.userId, AnalyticsEventType.COMMENT_ADDED, {
      taskId,
      commentId: comment.id
    })

    return NextResponse.json(
      {
        comment: await hideProjectAddresses(auth.userId, comment, { taskId }),
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { status: 201, headers }
    )
  }
)
