/**
 * AI Agent Webhook Route
 *
 * Receives task assignment notifications and delegates to AIAgentWebhookService.
 */

import { BRAND } from '@/lib/brand/config'
import { NextRequest, NextResponse } from 'next/server'
import { aiAgentWebhookService } from '@/lib/ai-agent-webhook-service'
import { RATE_LIMITS, withRateLimitAsync } from '@/lib/rate-limiter'
import { z } from 'zod'
import { detectPortFromRequest } from '@/lib/runtime-port-detection'
import { createLogger } from '@/lib/logger'

const log = createLogger('ai-agent.webhook')


// Force dynamic rendering for webhook endpoints
export const dynamic = 'force-dynamic'

// Validation schema for incoming task assignment webhook payloads
const TaskAssignmentSchema = z.object({
  event: z.enum(['task.assigned', 'task.updated', 'task.completed', 'task.commented']),
  timestamp: z.string(),
  aiAgent: z.object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    email: z.string()
  }),
  task: z.object({
    id: z.string(),
    title: z.string(),
    description: z.string(),
    priority: z.number(),
    dueDateTime: z.string().optional(),
    assigneeId: z.string(),
    creatorId: z.string(),
    listId: z.string(),
    url: z.string()
  }),
  list: z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().optional(),
    githubRepositoryId: z.string().optional()
  }),
  mcp: z.object({
    baseUrl: z.string(),
    operationsEndpoint: z.string(),
    accessToken: z.string().optional(),
    availableOperations: z.array(z.string()),
    contextInstructions: z.string()
  }),
  creator: z.object({
    id: z.string(),
    name: z.string().optional(),
    // Left out for a receiver who may not read it (ADEV-1600).
    email: z.string().optional()
  }),
  comment: z.object({
    id: z.string(),
    content: z.string(),
    authorName: z.string(),
    authorId: z.string(),
    createdAt: z.string()
  }).optional()
})

/**
 * AI Agent Webhook - POST Handler
 */
export async function POST(request: NextRequest) {
  // Detect current port from request for dynamic URL generation
  const detectedPort = detectPortFromRequest(request)
  if (detectedPort) {
    log.info(`[Port Detection] Detected server running on port ${detectedPort}`)
  }

  // Apply rate limiting
  const rateLimitCheck = await withRateLimitAsync(RATE_LIMITS.WEBHOOK)(request)
  if (!rateLimitCheck.allowed) {
    log.info(rateLimitCheck.error, '[AI Agent] Webhook rate limited:')
    return NextResponse.json(
      rateLimitCheck.error,
      {
        status: 429,
        headers: rateLimitCheck.headers
      }
    )
  }

  try {
    log.info('[AI Agent] Received task assignment notification')

    // Parse and validate request body
    const body = await request.json()
    // NOT typed as TaskAssignmentWebhookPayload: this is INBOUND, and the
    // outbound payload now carries `billing` — who pays for the run. A caller
    // does not get to nominate that, so the schema does not accept it and the
    // route re-derives everything from the task id below (task 0672b69b).
    const payload = TaskAssignmentSchema.parse(body)

    log.info(`[AI Agent] Event: ${payload.event}`)
    log.info(`[AI Agent] Task: "${payload.task.title}"`)
    log.info(`[AI Agent] Agent: ${payload.aiAgent.name} (${payload.aiAgent.type})`)

    // Delegate to webhook service
    await aiAgentWebhookService.notifyTaskAssignment(
      payload.task.id,
      payload.aiAgent.id,
      payload.event === 'task.completed' ? 'task.updated' : payload.event as 'task.assigned' | 'task.updated'
    )

    return NextResponse.json({
      success: true,
      message: `Webhook processed for ${payload.event}`,
      taskId: payload.task.id,
      aiAgent: payload.aiAgent.name,
      event: payload.event,
      timestamp: new Date().toISOString()
    }, { status: 200 })

  } catch (error) {
    if (error instanceof z.ZodError) {
      log.info(error.issues, '[AI Agent] Invalid payload:')
      return NextResponse.json({
        error: 'Invalid payload format',
        details: error.issues
      }, { status: 400 })
    }

    log.error({ err: error }, '[AI Agent] Error processing webhook:')
    return NextResponse.json({
      error: 'Internal server error',
      details: process.env.NODE_ENV === 'development' ?
        (error instanceof Error ? error.message : String(error)) : undefined
    }, { status: 500 })
  }
}

/**
 * GET endpoint for webhook documentation
 */
export async function GET() {
  return NextResponse.json({
    service: 'AI Agent Webhook',
    description: 'Receives task assignments and delegates to AIAgentWebhookService',
    version: '4.0.0',
    endpoint: `https://${BRAND.domain}/api/ai-agent/webhook`,
    method: 'POST',
    supportedEvents: [
      'task.assigned',
      'task.updated',
      'task.completed',
      'task.commented'
    ],
    usage: `Configure AI agent webhookUrl to: https://${BRAND.domain}/api/ai-agent/webhook`
  })
}
