/**
 * ADEV-381: the daily credential check warns a week ahead and files one task per credential.
 */
import { describe, expect, it } from 'vitest'
import {
  CREDENTIALS,
  appProbe,
  claudeProbe,
  claudeTokenExpiry,
  codexProbe,
  httpProbe,
  openTaskFor,
  taskFor,
  verdictFor,
} from '../../scripts/lib/credential-expiry'
import { RENEW_TOKEN_TITLE, renewalDescription } from '../../scripts/lib/harness-start'

const NOW = new Date('2026-11-29T12:00:00Z')
const inDays = (days: number) => new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000)

describe('verdictFor (ADEV-381)', () => {
  it('files nothing for an unset credential or a probe that could not tell', () => {
    expect(verdictFor({ state: 'unset' }, NOW).action).toBe('none')
    expect(verdictFor({ state: 'unknown', detail: 'HTTP 503' }, NOW).action).toBe('none')
  })

  it('files nothing for a working credential with no known expiry, or one expiring after the window', () => {
    expect(verdictFor({ state: 'ok' }, NOW).action).toBe('none')
    expect(verdictFor({ state: 'ok', expiresAt: inDays(30) }, NOW).action).toBe('none')
  })

  it('warns when the expiry is within 7 days', () => {
    const verdict = verdictFor({ state: 'ok', expiresAt: inDays(5) }, NOW)
    expect(verdict).toMatchObject({ action: 'file', urgency: 'expiring', detail: 'expires in 5 days' })
    expect(verdictFor({ state: 'ok', expiresAt: inDays(7.5) }, NOW)).toMatchObject({ action: 'file', urgency: 'expiring' })
    expect(verdictFor({ state: 'ok', expiresAt: inDays(8.5) }, NOW).action).toBe('none')
  })

  it('treats a passed expiry or a refused credential as failed', () => {
    expect(verdictFor({ state: 'ok', expiresAt: inDays(-1) }, NOW)).toMatchObject({ action: 'file', urgency: 'failed' })
    expect(verdictFor({ state: 'failed', detail: 'HTTP 401' }, NOW)).toMatchObject({ action: 'file', urgency: 'failed' })
  })
})

describe('probes (ADEV-381)', () => {
  it('the Claude token expires a year after the day it was issued', () => {
    expect(claudeTokenExpiry('2026-11-25')?.toISOString()).toBe('2027-11-25T00:00:00.000Z')
    expect(claudeTokenExpiry(undefined)).toBeUndefined()
    expect(claudeTokenExpiry('last tuesday')).toBeUndefined()
  })

  it('a usage limit is not a dead Claude token (ADEV-338)', () => {
    expect(claudeProbe({ configured: true, outcome: 'limited', issued: undefined }).state).toBe('unknown')
    expect(claudeProbe({ configured: true, outcome: 'refused', issued: undefined }).state).toBe('failed')
    expect(claudeProbe({ configured: false, outcome: undefined, issued: undefined }).state).toBe('unset')
    expect(claudeProbe({ configured: true, outcome: 'ok', issued: '2026-11-25' })).toMatchObject({ state: 'ok' })
  })

  it('the app probe reads the mint step outcome', () => {
    expect(appProbe({ configured: true, outcome: 'success' }).state).toBe('ok')
    expect(appProbe({ configured: true, outcome: 'failure' }).state).toBe('failed')
    expect(appProbe({ configured: true, outcome: 'skipped' }).state).toBe('unknown')
    expect(appProbe({ configured: false, outcome: undefined }).state).toBe('unset')
  })

  it('the Codex login must parse and carry a refresh token or an API key, and is skipped when unset', () => {
    expect(codexProbe(undefined).state).toBe('unset')
    expect(codexProbe('not json').state).toBe('failed')
    expect(codexProbe(JSON.stringify({ tokens: {} })).state).toBe('failed')
    expect(codexProbe(JSON.stringify({ tokens: { refresh_token: 'r' } })).state).toBe('ok')
    expect(codexProbe(JSON.stringify({ OPENAI_API_KEY: 'k' })).state).toBe('ok')
  })

  it('only 401 and 403 mean an HTTP credential is refused', () => {
    expect(httpProbe(200).state).toBe('ok')
    expect(httpProbe(401).state).toBe('failed')
    expect(httpProbe(403).state).toBe('failed')
    expect(httpProbe(500).state).toBe('unknown')
    expect(httpProbe(429).state).toBe('unknown')
    expect(httpProbe('network-error').state).toBe('unknown')
  })
})

describe('filing (ADEV-381)', () => {
  it('shares its Claude task title with agent-run.yml, so a dead token gets one task', () => {
    expect(CREDENTIALS['claude-code-token'].title).toBe(RENEW_TOKEN_TITLE)
    const tasks = [{ title: `${RENEW_TOKEN_TITLE}`, completed: false, identifier: 'ADEV-1' }]
    expect(openTaskFor(tasks, 'claude-code-token')?.identifier).toBe('ADEV-1')
  })

  it('finds an open task by title prefix, including the dated expiring form, and ignores completed ones', () => {
    const title = CREDENTIALS['socket-token'].title
    expect(openTaskFor([{ title: `${title} (expires 2026-12-01)`, completed: false }], 'socket-token')).not.toBeNull()
    expect(openTaskFor([{ title, completed: true }], 'socket-token')).toBeNull()
    expect(openTaskFor([{ title: 'Something else', completed: false }], 'socket-token')).toBeNull()
  })

  it('a failed credential is due now at top priority; an expiring one is due on its expiry day', () => {
    const failed = taskFor('agent-coder-app', { action: 'file', urgency: 'failed', detail: 'mint failed' }, { now: NOW, runUrl: 'RUN' })
    expect(failed).toMatchObject({ priority: 3, dueDateTime: NOW.toISOString(), reminderType: 'both' })
    expect(failed.title).toBe(CREDENTIALS['agent-coder-app'].title)

    const expiresAt = inDays(5)
    const expiring = taskFor('claude-code-token', { action: 'file', urgency: 'expiring', expiresAt, detail: 'expires in 5 days' }, { now: NOW, runUrl: 'RUN' })
    expect(expiring).toMatchObject({ priority: 2, dueDateTime: expiresAt.toISOString(), reminderTime: NOW.toISOString() })
    expect(expiring.title).toBe(`${RENEW_TOKEN_TITLE} (expires 2026-12-04)`)
    expect(expiring.description).toContain('CLAUDE_CODE_OAUTH_TOKEN_ISSUED')
    expect(expiring.description).toContain('RUN')
  })

  it('the refused-token task from agent-run.yml also records the issue date', () => {
    expect(renewalDescription({ runUrl: 'RUN', repo: 'Graceful-Tools/astrid-web' })).toContain('CLAUDE_CODE_OAUTH_TOKEN_ISSUED')
  })
})

describe('ADEV-562: the probe checks the Coder app, and its fix never undoes the ADEV-552 split', () => {
  it('names the coder app and its agent-environment secrets', () => {
    const entry = CREDENTIALS['agent-coder-app']
    expect(entry.title).toMatch(/Agent Coder/)
    expect(entry.where).toMatch(/CODER_APP_ID/)
    expect(entry.steps.join('\n')).toMatch(/CODER_APP_PRIVATE_KEY --repo Graceful-Tools\/astrid-web --env agent/)
  })
  it('never tells the owner to put the merge-capable Agent CI key in the agent environment', () => {
    for (const entry of Object.values(CREDENTIALS)) {
      expect(entry.steps.join('\n')).not.toMatch(/AGENT_APP_PRIVATE_KEY[^\n]*--env agent/)
    }
  })
})
