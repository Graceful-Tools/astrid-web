/**
 * ADEV-381: warn a week before an agent credential expires, not after a run fails.
 *
 * Token renewals kept surprising Jon. A cloud run failed, and only then did a renewal task
 * appear (ADEV-236). credential-expiry.yml probes each credential once a day, and this module
 * decides what each probe means and what to file. It is pure, so the decisions are unit-tested
 * and the script only does I/O.
 *
 * The rules:
 * - A credential that already fails gets a top-priority task, due now.
 * - One that expires within WARN_DAYS gets a task due on its expiry day.
 * - An unset credential is skipped, because not every harness is configured.
 * - A probe that could not tell (a network error, a 5xx) files nothing and is reported in
 *   the run log. A provider outage is not a renewal.
 * - One open task per credential. A daily run must not file seven a week, and completing
 *   the task lets the next problem file a new one.
 *
 * Never put a credential's value in a title, a description or a log line. Only names, dates
 * and HTTP statuses go anywhere.
 */
import { whyYouLine } from '@/lib/person-action'
import { RENEW_TOKEN_TITLE } from './harness-start'

export const WARN_DAYS = 7

/** `claude setup-token` issues a token valid for one year. */
export const CLAUDE_TOKEN_LIFETIME_DAYS = 365

export type CredentialId = 'claude-code-token' | 'agent-coder-app' | 'codex-auth' | 'socket-token'

export type ProbeResult =
  | { state: 'unset' }
  | { state: 'ok'; expiresAt?: Date }
  | { state: 'failed'; detail: string }
  | { state: 'unknown'; detail: string }

export type Verdict =
  | { action: 'none'; reason: string }
  | { action: 'file'; urgency: 'failed' | 'expiring'; expiresAt?: Date; detail: string }

type CredentialInfo = {
  /** Every task for this credential starts with this, so the run can find an open one. */
  title: string
  /** Where the value lives, for the renewal steps. */
  where: string
  /** What only the owner can do. Each step is one line. */
  steps: string[]
}

export const CREDENTIALS: Record<CredentialId, CredentialInfo> = {
  'claude-code-token': {
    // The same title agent-run.yml files when a run is refused (ADEV-236). Both paths find
    // the same open task, so one dead token never gets two tasks.
    title: RENEW_TOKEN_TITLE,
    where: '`CLAUDE_CODE_OAUTH_TOKEN`, astrid-web `agent` environment',
    steps: [
      'On the Mac: `claude setup-token`, and copy the token it prints.',
      '`gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo Graceful-Tools/astrid-web --env agent`, and paste it.',
      '`gh variable set CLAUDE_CODE_OAUTH_TOKEN_ISSUED --repo Graceful-Tools/astrid-web --env agent --body "$(date +%F)"`, so this check knows when the new token expires.',
    ],
  },
  'agent-coder-app': {
    // ADEV-552: coding jobs mint from the Astrid Agent Coder app. The Astrid Agent CI app (the ship bot
    // and workflow lander) lives only in `release`; its key must never go back into `agent` (ADEV-562).
    title: 'Fix the Astrid Agent Coder app key for agent runs',
    where: '`CODER_APP_ID` and `CODER_APP_PRIVATE_KEY`, astrid-web `agent` environment',
    steps: [
      'Check that the Astrid Agent Coder app is still installed on Graceful-Tools with access to astrid-web and astrid-core (org Settings → GitHub Apps → Astrid Agent Coder → Configure).',
      'If it is, generate a new private key (Developer settings → GitHub Apps → Astrid Agent Coder → Private keys), then `gh secret set CODER_APP_PRIVATE_KEY --repo Graceful-Tools/astrid-web --env agent < the-downloaded.pem`.',
      'Delete the downloaded `.pem` file and the old key on the app page.',
    ],
  },
  'codex-auth': {
    title: 'Renew the Codex login for cloud agent runs',
    where: '`CODEX_AUTH_JSON`, astrid-web `agent` environment',
    steps: [
      'On the Mac: `codex login`.',
      '`gh secret set CODEX_AUTH_JSON --repo Graceful-Tools/astrid-web --env agent < ~/.codex/auth.json`.',
    ],
  },
  'socket-token': {
    title: 'Renew the Socket API token for the package gate',
    where: '`SOCKET_API_TOKEN`, Graceful-Tools organisation secret',
    steps: [
      'In Socket (socket.dev → Settings → API tokens), create a token with the same scopes as the old one.',
      '`gh secret set SOCKET_API_TOKEN --org Graceful-Tools --visibility all`, and paste it.',
      'Revoke the old token in Socket.',
    ],
  },
}

const DAY_MS = 24 * 60 * 60 * 1000

export function daysUntil(when: Date, now: Date): number {
  return Math.floor((when.getTime() - now.getTime()) / DAY_MS)
}

/** What a probe result means for today. */
export function verdictFor(result: ProbeResult, now: Date, warnDays = WARN_DAYS): Verdict {
  switch (result.state) {
    case 'unset':
      return { action: 'none', reason: 'not configured' }
    case 'unknown':
      return { action: 'none', reason: `could not tell: ${result.detail}` }
    case 'failed':
      return { action: 'file', urgency: 'failed', detail: result.detail }
    case 'ok': {
      if (!result.expiresAt) return { action: 'none', reason: 'works; no expiry known' }
      const days = daysUntil(result.expiresAt, now)
      if (days < 0) return { action: 'file', urgency: 'failed', expiresAt: result.expiresAt, detail: 'its expiry date has passed' }
      if (days <= warnDays) {
        return { action: 'file', urgency: 'expiring', expiresAt: result.expiresAt, detail: `expires in ${days} day${days === 1 ? '' : 's'}` }
      }
      return { action: 'none', reason: `works; expires ${isoDay(result.expiresAt)}` }
    }
  }
}

export function isoDay(when: Date): string {
  return when.toISOString().slice(0, 10)
}

/**
 * The Claude token's expiry, from the day it was issued (the CLAUDE_CODE_OAUTH_TOKEN_ISSUED
 * variable). Undefined when the variable is unset or not a date, so the check still probes
 * the token but cannot warn ahead.
 */
export function claudeTokenExpiry(issued: string | undefined): Date | undefined {
  if (!issued || !/^\d{4}-\d{2}-\d{2}$/.test(issued.trim())) return undefined
  const day = new Date(`${issued.trim()}T00:00:00Z`)
  if (Number.isNaN(day.getTime())) return undefined
  return new Date(day.getTime() + CLAUDE_TOKEN_LIFETIME_DAYS * DAY_MS)
}

/**
 * The Claude probe's outcome, as agent-run.yml's "Check the Claude Code token" step reports it.
 * A usage limit is not a dead token (ADEV-338), and neither is a probe that never ran.
 */
export function claudeProbe(input: { configured: boolean; outcome: string | undefined; issued: string | undefined }): ProbeResult {
  if (!input.configured) return { state: 'unset' }
  if (input.outcome === 'limited') return { state: 'unknown', detail: 'usage limit reached, so the token could not be tested' }
  if (input.outcome === 'refused') return { state: 'failed', detail: 'Claude Code refused the token' }
  if (input.outcome !== 'ok') return { state: 'unknown', detail: `the probe did not run (${input.outcome || 'no outcome'})` }
  return { state: 'ok', expiresAt: claudeTokenExpiry(input.issued) }
}

/** The app-token mint step's outcome (`steps.<id>.outcome`). */
export function appProbe(input: { configured: boolean; outcome: string | undefined }): ProbeResult {
  if (!input.configured) return { state: 'unset' }
  if (input.outcome === 'success') return { state: 'ok' }
  if (input.outcome === 'failure') return { state: 'failed', detail: 'minting an installation token failed' }
  return { state: 'unknown', detail: `the mint step did not run (${input.outcome || 'no outcome'})` }
}

/**
 * The Codex login, read without printing it. auth.json holds a refresh token, and Codex
 * refreshes the short-lived access token itself, so the check is that the file is usable:
 * it parses and carries a refresh token. A value that is not usable fails every Codex run.
 */
export function codexProbe(raw: string | undefined): ProbeResult {
  if (!raw || !raw.trim()) return { state: 'unset' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { state: 'failed', detail: 'the value is not valid JSON' }
  }
  const tokens = (parsed as { tokens?: { refresh_token?: unknown } } | null)?.tokens
  const apiKey = (parsed as { OPENAI_API_KEY?: unknown } | null)?.OPENAI_API_KEY
  if (typeof tokens?.refresh_token === 'string' && tokens.refresh_token.length > 0) return { state: 'ok' }
  if (typeof apiKey === 'string' && apiKey.length > 0) return { state: 'ok' }
  return { state: 'failed', detail: 'the value has neither a refresh token nor an API key' }
}

/**
 * An authenticated call's HTTP status. 401 and 403 mean the credential is refused. Anything
 * else that is not 2xx says nothing about the credential.
 */
export function httpProbe(status: number | 'network-error'): ProbeResult {
  if (status === 'network-error') return { state: 'unknown', detail: 'the request did not complete' }
  if (status >= 200 && status < 300) return { state: 'ok' }
  if (status === 401 || status === 403) return { state: 'failed', detail: `the provider answered HTTP ${status}` }
  return { state: 'unknown', detail: `the provider answered HTTP ${status}` }
}

/** The open task for this credential, or null. */
export function openTaskFor<T extends { title?: string | null; completed?: boolean }>(tasks: T[], id: CredentialId): T | null {
  const prefix = CREDENTIALS[id].title
  return tasks.find(task => !task.completed && (task.title ?? '').startsWith(prefix)) ?? null
}

export type TaskFields = {
  title: string
  description: string
  priority: number
  dueDateTime: string
  reminderTime: string
  reminderType: 'both'
}

/**
 * The task to file for the owner. A failed credential is due now at top priority, like
 * renewalUrgency (ADEV-338). An expiring one is due on its expiry day, with a reminder now.
 */
export function taskFor(id: CredentialId, verdict: Extract<Verdict, { action: 'file' }>, input: { now: Date; runUrl: string }): TaskFields {
  const info = CREDENTIALS[id]
  const failed = verdict.urgency === 'failed'
  const due = failed || !verdict.expiresAt ? input.now : verdict.expiresAt
  const title = failed ? info.title : `${info.title} (expires ${isoDay(verdict.expiresAt as Date)})`
  const opening = failed
    ? `The daily credential check found this credential no longer works: ${verdict.detail}. Runs that need it fail until it is renewed.`
    : `The daily credential check found this credential ${verdict.detail} (${isoDay(verdict.expiresAt as Date)}). Renew it before then, and nothing fails.`
  const description = [
    opening,
    '',
    `Where it lives: ${info.where}.`,
    '',
    whyYouLine('only the credential\'s owner can renew it.'),
    '',
    ...info.steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    `Then complete this task. Filed by credential-expiry.yml (${input.runUrl}), ADEV-381. It files one task per credential at a time.`,
  ].join('\n')
  const at = input.now.toISOString()
  return { title, description, priority: failed ? 3 : 2, dueDateTime: due.toISOString(), reminderTime: at, reminderType: 'both' }
}
