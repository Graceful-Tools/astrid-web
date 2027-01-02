"use server"

import { notFound, redirect } from 'next/navigation'
import type { ConsentDetails } from '@/components/oauth-consent-details'
import { CAPABILITIES } from '@/lib/brand/capabilities'
import { agentEmail } from '@/lib/brand/agent-emails'
import {
  decideDeviceSignIn,
  findPendingDeviceSignIn,
  type DeviceCodeRefusal,
} from '@/lib/oauth/device-authorization'
import { getUnifiedSession } from '@/lib/session-utils'
import { giveAssignedToMeFilter } from '@/services/assigned-to-me-filter.service'

export type DeviceSignInState =
  | { view: 'enter'; error?: 'invalidCode' | 'tooManyAttempts' }
  | { view: 'off' }
  | { view: 'review'; userCode: string; details: ConsentDetails; agent: string | null }
  | { view: 'approved'; clientName: string }
  | { view: 'denied'; clientName: string }

function refused(reason: DeviceCodeRefusal): DeviceSignInState {
  if (reason === 'switched_off') return { view: 'off' }
  return { view: 'enter', error: reason === 'too_many_attempts' ? 'tooManyAttempts' : 'invalidCode' }
}

/**
 * Both steps of the page: a typed code, then the person's answer to what it is
 * for. Every rule is in lib/oauth/device-authorization.ts, so a request that
 * skips the first step meets the same checks.
 */
export async function submitDeviceSignIn(
  _previous: DeviceSignInState,
  formData: FormData,
): Promise<DeviceSignInState> {
  if (!CAPABILITIES.integrationMcp) notFound()
  const user = (await getUnifiedSession())?.user
  if (!user?.id) redirect(`/auth/signin?callbackUrl=${encodeURIComponent('/oauth/device')}`)

  const userCode = formData.get('user_code')?.toString() ?? ''
  const decision = formData.get('decision')?.toString()

  if (decision) {
    // Anything but an explicit approval is a refusal.
    const answer = decision === 'approve' || decision === 'approve_agent' ? decision : 'deny'
    const decided = await decideDeviceSignIn(user.id, userCode, answer)
    if (!decided.ok) return refused(decided.reason)
    if (answer === 'approve_agent') await giveAssignedToMeFilter(user.id)
    return { view: answer === 'deny' ? 'denied' : 'approved', clientName: decided.clientName }
  }

  const found = await findPendingDeviceSignIn(user.id, userCode)
  if (!found.ok) return refused(found.reason)
  const { client, scopes, agentMailbox } = found.request
  return {
    view: 'review',
    userCode,
    details: {
      client: {
        name: client.name,
        description: client.description,
        owner: client.owner && { name: client.owner.name, email: client.owner.email },
      },
      scopes,
      account: user.email || user.name || null,
    },
    agent: agentMailbox && agentEmail(agentMailbox),
  }
}
