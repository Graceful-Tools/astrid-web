/** Reading what a person's own computer sends (ADEV-1284). Pure. */

const COMPUTER_ID = /^[A-Za-z0-9._:-]{1,128}$/

export function parseComputerId(value: unknown): string | null {
  return typeof value === 'string' && COMPUTER_ID.test(value) ? value : null
}

export type ComputerRequestBody =
  | { action: 'claim'; computerId: string }
  | { action: 'heartbeat' | 'release';computerId: string; claimToken: string }
  | { action: 'reply'; computerId: string; claimToken: string; content: string }

export function parseComputerRequestBody(
  body: unknown,
): { ok: true; value: ComputerRequestBody } | { ok: false; error: string } {
  const { action, computerId: rawId, claimToken, content } = (body ?? {}) as Record<string, unknown>
  const computerId = parseComputerId(rawId)
  if (!computerId) return { ok: false, error: 'computerId is required (up to 128 characters)' }
  if (action === 'claim') return { ok: true, value: { action, computerId } }
  if (action !== 'heartbeat' && action !== 'release' && action !== 'reply') {
    return { ok: false, error: 'action must be one of: claim, heartbeat, release, reply' }
  }
  if (typeof claimToken !== 'string' || !claimToken) return { ok: false, error: 'claimToken is required' }
  if (action !== 'reply') return { ok: true, value: { action, computerId, claimToken } }
  if (typeof content !== 'string' || !content.trim()) return { ok: false, error: 'content is required' }
  return { ok: true, value: { action, computerId, claimToken, content } }
}
