/**
 * Where a claim comes from (ADEV-676): the DEVICE and the SESSION on it. The agent (Claude,
 * Copilot, Codex, Gemini, ...) is already the claim's own identity; these say which machine and
 * which run of that agent, so three cloud slots, two Claude Code sessions on one Mac, or a
 * Copilot and a Claude run on the same box each read as their own line on a Doing card.
 *
 * Labels, never a gate: the server records them in the task's event trail and shows them; no
 * claim, heartbeat or release is refused over them. (`workerId` is the gate, ADEV-448.)
 *
 * - device: `ASTRID_DEVICE_LABEL` ("second Mac"); on GitHub Actions `cloud`; else the host name
 *   without its `.local` or domain suffix.
 * - session: `ASTRID_SESSION_LABEL`; on GitHub Actions `run <id>` plus ` · slot <n>` for an
 *   agent-run matrix slot; else `pid <parent pid>`, the process that started this one (the
 *   Claude Code session for the MCP server, the loop tick for a script).
 * - sessionUrl: on GitHub Actions, the run's page.
 */
import { hostname as osHostname } from 'node:os'

export const WORKER_LABEL_MAX = 64

export interface WorkerIdentity {
  device: string | null
  session: string | null
  sessionUrl: string | null
}

/** Letters, digits, spaces and . _ : / # ( ) · -, trimmed and at most WORKER_LABEL_MAX long; null when nothing is left. */
export function cleanWorkerLabel(value: unknown): string | null {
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

export function deriveWorkerIdentity(
  env: Record<string, string | undefined> = process.env,
  host: { hostname: () => string; ppid: number } = { hostname: osHostname, ppid: process.ppid },
): WorkerIdentity {
  const actions = env.GITHUB_ACTIONS === 'true'
  let hostDevice: string | null = null
  if (!actions) {
    try {
      hostDevice = cleanWorkerLabel(host.hostname().replace(/\.local$/i, '').split('.')[0])
    } catch {
      hostDevice = null
    }
  }
  const device = cleanWorkerLabel(env.ASTRID_DEVICE_LABEL) ?? (actions ? 'cloud' : hostDevice)

  const runId = actions ? cleanWorkerLabel(env.GITHUB_RUN_ID) : null
  const slot = cleanWorkerLabel(env.ASTRID_AGENT_SLOT)
  const derivedSession = runId
    ? `run ${runId}${slot ? ` · slot ${slot}` : ''}`
    : !actions && host.ppid > 0 ? `pid ${host.ppid}` : null
  const session = cleanWorkerLabel(env.ASTRID_SESSION_LABEL) ?? derivedSession

  const server = env.GITHUB_SERVER_URL
  const repo = env.GITHUB_REPOSITORY
  const sessionUrl = runId && server && repo && /^https:\/\//.test(server) && /^[\w.-]+\/[\w.-]+$/.test(repo)
    ? `${server.replace(/\/$/, '')}/${repo}/actions/runs/${runId}`
    : null

  return { device, session, sessionUrl }
}

/** The identity as claim request fields, leaving out what is unknown. */
export function workerIdentityFields(identity: WorkerIdentity): { device?: string; session?: string; sessionUrl?: string } {
  return {
    ...(identity.device ? { device: identity.device } : {}),
    ...(identity.session ? { session: identity.session } : {}),
    ...(identity.sessionUrl ? { sessionUrl: identity.sessionUrl } : {}),
  }
}
