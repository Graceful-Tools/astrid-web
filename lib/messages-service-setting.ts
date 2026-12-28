/**
 * Does one approved service answer Messages for everyone here (ADEV-1377)?
 *
 * The setting decides WHO answers and the runtime binding decides whether that
 * service may do so now. They are separate on purpose: while the setting is on,
 * a service that is down, suspended or misconfigured leaves messages waiting. It
 * never hands them back to a personal key, an on-device model or a computer.
 */

import { IS_ASTRID_IDENTITY } from '@/lib/brand/config'
import { messagesServiceBindingSetting, runtimeBindingEnrollmentEnabled } from '@/lib/env'

/** The binding that answers Messages, or null: off, or a deployment that may not have one. */
export function messagesServiceBindingId(): string | null {
  // Only a dedicated single-business deployment, and never the shared hosted service.
  if (IS_ASTRID_IDENTITY || !runtimeBindingEnrollmentEnabled()) return null
  return messagesServiceBindingSetting()
}
