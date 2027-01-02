import { NextRequest, NextResponse } from 'next/server'
import { getUnifiedSession } from '@/lib/session-utils'
import { getPrisma8 } from '@/lib/prisma8'
import { encryptField } from '@/lib/field-encryption'
import { z } from 'zod'
import { createLogger } from '@/lib/logger'
import { createSafeErrorResponse } from '@/lib/logging/error-sanitizer'

const log = createLogger('push.subscribe')


const PushSubscriptionSchema = z.object({
  subscription: z.object({
    endpoint: z.string(),
    keys: z.object({
      p256dh: z.string(),
      auth: z.string(),
    }),
  }),
  userEmail: z.string().email().optional(), // For testing with different users
})

export async function POST(request: NextRequest) {
  try {
    const session = await getUnifiedSession()
    
    if (!session?.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await request.json()
    const { subscription, userEmail } = PushSubscriptionSchema.parse(body)

    // Determine target user (for testing purposes)
    const targetEmail = userEmail || session.user.email
    
    // Get target user
    const db = await getPrisma8()
    const user = await db.orm.public.User.where({ email: targetEmail }).select('id', 'email').first()

    if (!user) {
      return NextResponse.json({ 
        error: `User not found: ${targetEmail}` 
      }, { status: 404 })
    }

    log.info(`🔔 Setting up push subscription for user ${user.email} (${user.id})`)

    // Check if subscription already exists
    const existingSubscription = await db.orm.public.PushSubscription
      .where({ userId: user.id, endpoint: subscription.endpoint })
      .select('id')
      .first()

    if (existingSubscription) {
      // Update existing subscription to active
      // Encrypt sensitive keys before storage
      await db.orm.public.PushSubscription.where({ id: existingSubscription.id }).updateAndCount({
        isActive: true,
        p256dh: encryptField(subscription.keys.p256dh),
        auth: encryptField(subscription.keys.auth),
      })
      
      log.info(`🔔 Updated existing push subscription for user ${user.email}`)
      
      return NextResponse.json({
        success: true,
        message: 'Push subscription updated successfully',
        subscriptionId: existingSubscription.id,
      })
    }

    // Create new subscription with encrypted keys
    const newSubscription = await db.orm.public.PushSubscription.select('id').create({
      userId: user.id,
      endpoint: subscription.endpoint,
      p256dh: encryptField(subscription.keys.p256dh),
      auth: encryptField(subscription.keys.auth),
      isActive: true,
    })

    log.info(`🔔 Created new push subscription for user ${user.email}: ${newSubscription.id}`)

    return NextResponse.json({
      success: true,
      message: `Push subscription created for ${user.email}`,
      subscriptionId: newSubscription.id,
    })

  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ 
        error: 'Invalid subscription data', 
        details: error.issues 
      }, { status: 400 })
    }
    
    log.error({ err: error }, 'Error saving push subscription:')
    return NextResponse.json(createSafeErrorResponse(error), { status: 500 })
  }
}