/**
 * Where an agent claim came from (ADEV-676): the DEVICE ("cloud", "second-mac", a host name) and
 * the SESSION on it ("run 4775… · slot 2", "pid 811"), plus the session's run page when it has one.
 * The agent itself (Claude, Copilot, Codex, Gemini, ...) is the claiming account.
 *
 * Every claim that names a device or session leaves one comment on the task, authored by the
 * agent, so the card says who picked it up, where and when, and several sessions of one agent can
 * be told apart. Labels, never a gate: nothing is refused over them. The claim gate is
 * `claimWorkerId` (ADEV-448), which this does not touch.
 */

export const WORKER_LABEL_MAX = 64

/**
 * A device or session label as kept: letters, digits, spaces and . _ : / # ( ) · -, trimmed, at
 * most WORKER_LABEL_MAX characters. Null when absent or nothing is left. A bad label is dropped,
 * never a reason to refuse the claim. (The SDK's `cleanWorkerLabel` shapes what loops send; this
 * is the server's own word on what is kept.)
 */
export function parseClaimLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N} ._:/#()·-]/gu, '')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, WORKER_LABEL_MAX)
    .trim()
  return cleaned || null
}

/** A session link: a GitHub Actions run page and nothing else, so a claim cannot plant an arbitrary link on a task. */
export function parseSessionUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 300) return null
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+(\/attempts\/\d+)?$/.test(value) ? value : null
}

/** Where a claim came from, as the claim routes accept it. */
export interface ClaimOrigin {
  device?: string
  session?: string
  sessionUrl?: string
}

/** The claim origin fields of a request body, cleaned; absent fields are left out. */
export function parseClaimOrigin(body: Record<string, unknown>): ClaimOrigin {
  const device = parseClaimLabel(body.device)
  const session = parseClaimLabel(body.session)
  const sessionUrl = parseSessionUrl(body.sessionUrl)
  return {
    ...(device ? { device } : {}),
    ...(session ? { session } : {}),
    ...(sessionUrl ? { sessionUrl } : {}),
  }
}

const CLAIM_ORIGIN_PREFIX = 'Picked up on '

/** Is this the comment a claim leaves, rather than something the agent said? */
export const isClaimOriginComment = (content: string): boolean => content.startsWith(CLAIM_ORIGIN_PREFIX)

/**
 * The claim comment, e.g. "Picked up on cloud · run 4775 · slot 2 (https://github.com/…/runs/4775)".
 * Null when the claim named neither a device nor a session: there is nothing to say.
 */
export function claimOriginComment(origin: ClaimOrigin): string | null {
  const where = [parseClaimLabel(origin.device), parseClaimLabel(origin.session)].filter(Boolean).join(' · ')
  if (!where) return null
  const url = parseSessionUrl(origin.sessionUrl)
  return `${CLAIM_ORIGIN_PREFIX}${where}${url ? ` (${url})` : ''}.`
}
