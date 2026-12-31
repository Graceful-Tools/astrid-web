/**
 * API endpoint to create a coding workflow for a task
 */

import { BRAND } from '@/lib/brand/config'
import { agentEmail, UNKNOWN_CREATOR_EMAIL } from '@/lib/brand/agent-emails'
import { NextRequest, NextResponse } from 'next/server'
import { getTaskForUser } from '@/services/task.service'
import { getUnifiedSession } from '@/lib/session-utils'
import { prisma } from '@/lib/prisma'
import { isCodingAgent } from '@/lib/ai-agent-utils'
import { createLogger } from '@/lib/logger'
import { capabilityGate } from '@/lib/brand/capabilities'
import { safeUserSelect } from '@/lib/user-select'
import { hideProjectAddresses } from '@/lib/project-addresses'

const log = createLogger('coding-workflow.create')


export async function POST(request: NextRequest) {
  // A deployment without the coding agent must refuse server-side (AWTD-1094).
  const capabilityBlocked = capabilityGate('codingAgent')
  if (capabilityBlocked) return capabilityBlocked

  try {
    // Verify user session
    const session = await getUnifiedSession()
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await request.json()
    const { taskId, assigneeId, aiService, repositoryId } = body

    // Validate required fields
    if (!taskId || !assigneeId) {
      return NextResponse.json(
        { error: 'Missing required fields: taskId, assigneeId' },
        { status: 400 }
      )
    }

    // Verify the task exists and user has access
    // Fetch and authorise together — services/task.service.ts owns both, so the
    // include shape and the check cannot drift apart. (Task 017a569a.)
    const access = await getTaskForUser(taskId, session.user.id)
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status })
    }
    const task = access.task

    // Verify assignee is a coding agent
    const assignee = await prisma.user.findUnique({
      where: { id: assigneeId },
      select: {
        id: true,
        isAIAgent: true,
        aiAgentType: true,
        isActive: true
      }
    })

    if (!assignee || !isCodingAgent(assignee)) {
      return NextResponse.json(
        { error: 'Assignee is not a coding agent' },
        { status: 400 }
      )
    }

    // Check if workflow already exists for this task
    const existingWorkflow = await prisma.codingTaskWorkflow.findUnique({
      where: { taskId }
    })

    if (existingWorkflow) {
      return NextResponse.json(
        { workflow: existingWorkflow, message: 'Workflow already exists' },
        { status: 200 }
      )
    }

    // Get list configuration for defaults - find first list with a repository (task may be in multiple lists)
    const taskList = task.lists.find(l => l.githubRepositoryId) || task.lists[0]
    const defaultRepositoryId = repositoryId || taskList?.githubRepositoryId || null
    const defaultAiService = aiService || taskList?.preferredAiProvider || 'claude'

    // Validate repository is configured
    if (!defaultRepositoryId) {
      return NextResponse.json(
        {
          error: 'No repository configured',
          message: 'Please configure a GitHub repository for this list in List Settings → Settings → Pick a repository',
          requiresSetup: true
        },
        { status: 400 }
      )
    }

    // Create the coding workflow
    const workflow = await prisma.codingTaskWorkflow.create({
      data: {
        taskId,
        repositoryId: defaultRepositoryId,
        aiService: defaultAiService,
        status: 'PENDING'
      },
      include: {
        task: {
          include: {
            creator: { select: safeUserSelect },
            assignee: { select: safeUserSelect }
          }
        }
      }
    })

    log.info(`🤖 [CodingWorkflow] Created workflow ${workflow.id} for task ${taskId}`)

    // ✅ CRITICAL: Send webhook to user's Claude Code Remote server
    // This is the primary path for triggering AI coding agents
    try {
      const { aiAgentWebhookService } = await import('@/lib/ai-agent-webhook-service')
      const { getBaseUrl, getTaskUrl } = await import('@/lib/base-url')

      const assigneeUser = await prisma.user.findUnique({
        where: { id: assigneeId },
        select: { id: true, name: true, email: true, aiAgentType: true }
      })

      const { resolveAgentRunBilling } = await import('@/lib/ai/agent-execution-mode')
      const billing = resolveAgentRunBilling({
        aiAgentConfiguredBy: taskList?.aiAgentConfiguredBy,
        listOwnerId: taskList?.ownerId,
        creatorId: task.creatorId,
      })

      const receiverId = billing.userId || session.user.id
      const { creator } = await hideProjectAddresses(receiverId, { creator: task.creator }, { taskId })

      const baseUrl = getBaseUrl()
      const webhookPayload = {
        event: 'task.assigned' as const,
        timestamp: new Date().toISOString(),
        aiAgent: {
          id: assigneeUser?.id || assigneeId,
          name: assigneeUser?.name || 'Claude Agent',
          type: assigneeUser?.aiAgentType || 'claude_agent',
          email: assigneeUser?.email || agentEmail('claude'),
        },
        task: {
          id: task.id,
          title: task.title,
          description: task.description || '',
          priority: task.priority,
          dueDateTime: task.dueDateTime?.toISOString(),
          assigneeId: assigneeId,
          creatorId: task.creatorId,
          listId: taskList?.id || '',
          url: getTaskUrl(task.id),
        },
        list: {
          id: taskList?.id || '',
          name: taskList?.name || 'Default',
          githubRepositoryId: taskList?.githubRepositoryId || undefined,
        },
        mcp: {
          baseUrl,
          operationsEndpoint: `${baseUrl}/api/mcp/operations`,
          availableOperations: ['task.read', 'task.update', 'task.comment'],
          contextInstructions: `Use the ${BRAND.appName} MCP server to interact with tasks.`,
        },
        creator: {
          id: task.creatorId || session.user.id,
          name: creator?.name || session.user.name || undefined,
          // Left out, never replaced, when the receiver may not read it (ADEV-1600).
          email: creator ? creator.email : session.user.email || UNKNOWN_CREATOR_EMAIL,
        },
        // The list's configured user pays and receives the run, never the task
        // creator — see resolveAgentRunBilling and task 0672b69b.
        billing,
      }

      log.info(`🚀 [CodingWorkflow] Sending webhook for task ${taskId} to ${billing.userId} (billed via ${billing.source})`)
      const webhookResult = await aiAgentWebhookService.sendToUserWebhook(
        receiverId,
        'task.assigned',
        webhookPayload
      )

      if (webhookResult.sent) {
        log.info(`✅ [CodingWorkflow] Webhook sent successfully to Claude Code Remote`)
      } else {
        log.info(`📋 [CodingWorkflow] No webhook configured, using cloud processing`)
      }
    } catch (webhookError) {
      log.error({ err: webhookError }, `❌ [CodingWorkflow] Webhook error (non-fatal):`)
      // Don't fail the request if webhook fails - workflow was created successfully
    }

    return NextResponse.json({
      workflow: await hideProjectAddresses(session.user.id, workflow, { taskId }),
      message: 'Coding workflow created successfully'
    })

  } catch (error) {
    log.error({ err: error }, 'Error creating coding workflow:')
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}