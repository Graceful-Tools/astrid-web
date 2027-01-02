/**
 * Agent Task Comments API
 *
 * GET /api/v1/agent/tasks/:id/comments — list comments
 * POST /api/v1/agent/tasks/:id/comments — post a comment
 */

import { NextResponse } from 'next/server'
import { getPrisma8 } from '@/lib/prisma8'
import { commentWithAuthor, taskForComment } from '@/lib/prisma8-shapes'
import { hideProjectAddresses } from '@/lib/project-addresses'
import { createCommentWithSideEffects } from '@/services/comment.service'
import { checkAgentRateLimit, addRateLimitHeaders, AGENT_RATE_LIMITS } from '@/lib/agent-rate-limiter'
import { withAgentAuth } from '@/lib/api-agent-auth-wrapper'
import { createLogger } from '@/lib/logger'

const log = createLogger('v1.agent.tasks.comments')

type RouteContext = { params: Promise<{ id: string }> }

export const GET = withAgentAuth<RouteContext>(
  { requiredScopes: ['tasks:read'], tag: 'v1.agent.tasks.comments' },
  async (req, auth, { params }) => {
    const rateCheck = await checkAgentRateLimit(req, auth, AGENT_RATE_LIMITS.COMMENTS)
    if (rateCheck.response) return rateCheck.response

    const { id } = await params

    // Agents can only see comments on tasks assigned to them
    const db = await getPrisma8()
    const task = await db.orm.public.Task.where({ id, assigneeId: auth.userId }).select('id').first()

    if (!task) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }

    const comments = await db.orm.public.Comment
      .where({ taskId: id })
      .include('author', user => user.select('id', 'name', 'email', 'isAIAgent'))
      .orderBy(comment => comment.createdAt.asc())
      .all()

    return addRateLimitHeaders(
      NextResponse.json({
        comments: (await hideProjectAddresses(auth.userId, comments)).map(c => ({
          id: c.id,
          content: c.content,
          authorName: c.author?.name || c.author?.email || null,
          authorId: c.author?.id || c.authorId,
          isAgent: c.author?.isAIAgent ?? false,
          createdAt: new Date(c.createdAt).toISOString(),
        })),
      }),
      rateCheck.headers
    )
  }
)

export const POST = withAgentAuth<RouteContext>(
  { requiredScopes: ['tasks:read', 'comments:write'], tag: 'v1.agent.tasks.comments' },
  async (req, auth, { params }) => {
    const rateCheckPost = await checkAgentRateLimit(req, auth, AGENT_RATE_LIMITS.COMMENTS)
    if (rateCheckPost.response) return rateCheckPost.response

    const { id } = await params

    const db = await getPrisma8()
    const task = await taskForComment(db.orm.public).where({ id, assigneeId: auth.userId }).first()

    if (!task) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }

    // Per-task spam guard: max 10 comments per minute per agent
    const recent = await db.orm.public.Comment
      .where({ taskId: id, authorId: auth.userId })
      .where(comment => comment.createdAt.gte(new Date(Date.now() - 60_000)))
      .aggregate(aggregate => ({ comments: aggregate.count() }))
    if (recent.comments >= 10) {
      return NextResponse.json({ error: 'Rate limit: max 10 comments per minute per task' }, { status: 429 })
    }

    const body = await req.json()
    if (!body.content || typeof body.content !== 'string') {
      return NextResponse.json({ error: 'content is required' }, { status: 400 })
    }

    const content = body.content.slice(0, 10_000)

    const outcome = await createCommentWithSideEffects({
      task,
      authorId: auth.userId,
      content,
      type: 'MARKDOWN',
    })

    if (outcome.kind === 'invalid') {
      return NextResponse.json({ error: outcome.error }, { status: 400 })
    }
    if (outcome.kind === 'conflict') {
      return NextResponse.json({ error: outcome.error }, { status: 409 })
    }

    const comment = outcome.comment

    return addRateLimitHeaders(
      NextResponse.json(
        {
          comment: {
            id: comment.id,
            content: comment.content,
            authorName: comment.author?.name || comment.author?.email || null,
            authorId: auth.userId,
            isAgent: true,
            createdAt: new Date(comment.createdAt).toISOString(),
          },
        },
        { status: 201 }
      ),
      rateCheckPost.headers
    )
  }
)
