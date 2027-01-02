/**
 * Individual Comment API v1
 *
 * GET /api/v1/comments/:id - Get a single comment
 * PUT /api/v1/comments/:id - Update a comment
 * DELETE /api/v1/comments/:id - Delete a comment
 */

import { NextResponse } from 'next/server'
import {
  routeIdParamsSchema,
  v1CommentUpdateRequestSchema,
} from '@/lib/api-contracts/shared-schemas'
import { parseJsonBody, parseRouteParams } from '@/lib/api-validation'
import type { V1ResponseMeta } from '@/lib/api-contracts/v1-ios-shapes'
import { getDeprecationWarning } from '@/lib/api-auth-middleware'
import { getPrisma8 } from '@/lib/prisma8'
import { commentAlone, commentForPermission, type CommentEdited } from '@/lib/prisma8-shapes'
import { trackEventFromRequest, AnalyticsEventType } from '@/lib/analytics-events'
import { withAuth } from '@/lib/api-auth-wrapper'
import { nameCommentAgents } from '@/lib/custom-agents/agent-names'
import { createLogger } from '@/lib/logger'
import { hideProjectAddresses } from '@/lib/project-addresses'
import { userCanAccessTask } from "@/services/task.service"
import { canDeleteComment } from "@/lib/comment-permissions"
import {
  deleteCommentWithSideEffects,
  updateCommentWithSideEffects,
} from "@/services/comment.service"

const log = createLogger('v1.comments.id')

type RouteContext = { params: Promise<{ id: string }> }

interface V1CommentMutationResponse {
  comment: CommentEdited
  meta: V1ResponseMeta
}

/**
 * GET /api/v1/comments/:id
 * Get a single comment by ID
 */
export const GET = withAuth<RouteContext>(
  { scopes: ['comments:read'], tag: 'v1.comments.id' },
  async (_req, auth, { params }) => {
    const parsedParams = await parseRouteParams(params, routeIdParamsSchema)
    if (!parsedParams.ok) return parsedParams.response
    const { id } = parsedParams.data

    const db = await getPrisma8()
    const comment = await commentAlone(db.orm.public).where({ id }).first()

    if (!comment?.task) {
      return NextResponse.json({ error: 'Comment not found' }, { status: 404 })
    }

    // Verify user has access to the task — the shared rule,
    // services/task.service.ts (task 017a569a, slice 5). Fifth copy of this
    // three-way check to be folded in, and the only one that was fully inline
    // rather than behind a local helper.
    const hasAccess = userCanAccessTask(comment.task, auth.userId)

    if (!hasAccess) {
      return NextResponse.json(
        { error: 'Access denied to this comment' },
        { status: 403 }
      )
    }

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) headers['X-Deprecation-Warning'] = deprecationWarning

    // Remove task from response (don't expose task data in comment endpoint)
    const { task, ...rest } = comment
    const [commentData] = await nameCommentAgents([rest], task.lists.map(list => list.id))

    return NextResponse.json(
      {
        comment: await hideProjectAddresses(auth.userId, commentData),
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)

/**
 * PUT /api/v1/comments/:id
 * Update a comment (only the author can update)
 *
 * Body: { content: string (required) }
 */
export const PUT = withAuth<RouteContext>(
  { scopes: ['comments:write'], tag: 'v1.comments.id' },
  async (req, auth, { params }) => {
    const parsedParams = await parseRouteParams(params, routeIdParamsSchema)
    if (!parsedParams.ok) return parsedParams.response
    const { id } = parsedParams.data
    const parsedBody = await parseJsonBody(req, v1CommentUpdateRequestSchema)
    if (!parsedBody.ok) return parsedBody.response
    const { content } = parsedBody.data

    // The task and its lists come along because the broadcast below needs the
    // audience — everyone who can see this comment.
    const db = await getPrisma8()
    const existingComment = await commentForPermission(db.orm.public).where({ id }).first()

    if (!existingComment?.task) {
      return NextResponse.json({ error: 'Comment not found' }, { status: 404 })
    }

    if (existingComment.authorId !== auth.userId) {
      return NextResponse.json(
        { error: 'You can only edit your own comments' },
        { status: 403 }
      )
    }

    const comment = await updateCommentWithSideEffects({
      commentId: id,
      content,
      task: existingComment.task,
      editor: { id: auth.userId, name: auth.user?.name, email: auth.user?.email },
    })

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) headers['X-Deprecation-Warning'] = deprecationWarning

    const responseBody = {
      comment: await hideProjectAddresses(auth.userId, comment),
      meta: { apiVersion: 'v1', authSource: auth.source },
    } satisfies V1CommentMutationResponse

    return NextResponse.json(
      responseBody,
      { headers }
    )
  }
)

/**
 * DELETE /api/v1/comments/:id
 * Delete a comment (author, task creator, or list admin can delete)
 */
export const DELETE = withAuth<RouteContext>(
  { scopes: ['comments:delete'], tag: 'v1.comments.id' },
  async (req, auth, { params }) => {
    const parsedParams = await parseRouteParams(params, routeIdParamsSchema)
    if (!parsedParams.ok) return parsedParams.response
    const { id } = parsedParams.data

    const db = await getPrisma8()
    const existingComment = await commentForPermission(db.orm.public).where({ id }).first()

    if (!existingComment?.task) {
      return NextResponse.json({ error: 'Comment not found' }, { status: 404 })
    }

    const task = existingComment.task

    // Author, the people responsible for the task, or a list admin.
    if (!canDeleteComment(existingComment.authorId, task, auth.userId)) {
      return NextResponse.json(
        { error: 'You can only delete your own comments or comments on tasks you manage' },
        { status: 403 }
      )
    }

    await deleteCommentWithSideEffects({
      commentId: id,
      task,
      actor: {
        id: auth.userId,
        name: auth.user?.name,
        email: auth.user?.email,
        isAIAgent: auth.isAIAgent,
      },
    })

    trackEventFromRequest(req, auth.userId, AnalyticsEventType.COMMENT_DELETED, {
      taskId: task.id,
      commentId: id
    })

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) headers['X-Deprecation-Warning'] = deprecationWarning

    return NextResponse.json(
      {
        success: true,
        message: 'Comment deleted successfully',
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)
