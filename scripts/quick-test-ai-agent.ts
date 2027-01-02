#!/usr/bin/env npx tsx

/**
 * Quick AI Agent Test
 * Simple test to verify AI agent responds to task assignments
 */

import { withScriptPrisma, type ScriptDatabase } from './lib/script-prisma'
import { aiAgentWebhookService } from '@/lib/ai-agent-webhook-service'

async function quickTest({ models }: ScriptDatabase) {
  console.log('🚀 Quick AI Agent Response Test\n')

  try {
    // 1. Find AI agent
    const aiAgent = await models.User.where({ isAIAgent: true, aiAgentType: 'claude_agent' }).first()

    if (!aiAgent) {
      console.error('❌ AI agent not found')
      return
    }

    console.log('🤖 AI Agent:', aiAgent.name)
    console.log('🔗 Webhook URL:', aiAgent.webhookUrl)

    // 2. Find or create a simple test task
    let task = await models.Task.where({ title: 'Quick Test Task', assigneeId: aiAgent.id }).first()

    if (!task) {
      // Create a minimal test task
      const testUser = await models.User.where({ isAIAgent: false }).first()

      if (!testUser) {
        console.error('❌ No regular users found to create test task')
        return
      }

      const testList = await models.TaskList.where({ ownerId: testUser.id }).first()

      if (!testList) {
        console.error('❌ No lists found to create test task')
        return
      }

      task = await models.Task.create({
        title: 'Quick Test Task',
        description: 'Testing AI agent response',
        priority: 1,
        assigneeId: aiAgent.id,
        creatorId: testUser.id,
        lists: lists => lists.connect([{ id: testList.id }])
      })

      console.log('📋 Created test task:', task.title)
    } else {
      console.log('📋 Using existing test task:', task.title)
    }

    // 3. Count current comments
    const agentComments = models.Comment.where({ taskId: task.id, authorId: aiAgent.id })
    const { count: beforeComments } = await agentComments.aggregate(rows => ({ count: rows.count() }))

    console.log('💬 Comments before:', beforeComments)

    // 4. Trigger AI agent notification
    console.log('🚀 Triggering AI agent notification...')
    await aiAgentWebhookService.notifyTaskAssignment(task.id, aiAgent.id)

    // 5. Wait and check for response
    console.log('⏳ Waiting 3 seconds for response...')
    await new Promise(resolve => setTimeout(resolve, 3000))

    const { count: afterComments } = await agentComments.aggregate(rows => ({ count: rows.count() }))

    console.log('💬 Comments after:', afterComments)

    if (afterComments > beforeComments) {
      console.log('✅ SUCCESS: AI agent responded with comments!')

      const latestComment = await agentComments.orderBy(row => row.createdAt.desc()).first()

      if (latestComment) {
        console.log('\n📝 Latest AI agent comment:')
        console.log('---')
        console.log(latestComment.content.substring(0, 300))
        if (latestComment.content.length > 300) {
          console.log('...')
        }
        console.log('---')
      }

      console.log('\n🎉 AI Agent workflow is working!')
      console.log('💡 Try assigning a task in the web interface to see real-time responses')

    } else {
      console.log('❌ FAILED: AI agent did not respond')
      console.log('\n🔍 Debug Info:')
      console.log('  • Check webhook URL configuration')
      console.log('  • Check server logs for errors')
      console.log('  • Verify /api/ai-agent/webhook endpoint is working')
    }

  } catch (error) {
    console.error('❌ Test failed:', error)
  }
}

withScriptPrisma(quickTest).catch(console.error)
