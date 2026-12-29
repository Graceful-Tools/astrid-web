/**
 * @vitest-environment jsdom
 */

/**
 * AWTD-1575: the run-mode control once said "I run it" in English in every
 * locale. It is rendered in each one and compared with that locale's own words.
 * (The sentence above the list that named the control is gone: ADEV-1221.)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import React from 'react'
import { render, screen, within } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { AgentHub } from '@/components/agent-hub'
import { applyBrandToMessages } from '@/lib/brand/i18n-values'

// tests/setup.ts answers every key in English; this is about each locale's own words.
vi.unmock('@/lib/i18n/client')

vi.mock('@/lib/brand/capabilities', () => ({ CAPABILITIES: { integrationMcp: true } }))
vi.mock('@/components/webhook-settings-manager', () => ({ WebhookSettingsManager: () => null }))
vi.mock('@/components/custom-agent-manager', () => ({ CustomAgentManager: () => null }))
vi.mock('@/components/github-copilot-mcp-setup', () => ({ GitHubCopilotMcpSetup: () => null }))
vi.mock('@/lib/api', () => ({
  apiGet: async (url: string) =>
    url.includes('/agent-modes') ? global.fetch(url) : new Response(JSON.stringify({ connections: [] })),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiCall: vi.fn(),
}))

const LOCALES_DIR = join(process.cwd(), 'lib/i18n/locales')
const LOCALES = readdirSync(LOCALES_DIR)
  .filter((file) => file.endsWith('.json'))
  .map((file) => basename(file, '.json'))

type YourAgents = { astridRuns: string; selfRuns: string }

function messagesFor(locale: string) {
  return applyBrandToMessages(JSON.parse(readFileSync(join(LOCALES_DIR, `${locale}.json`), 'utf8')))
}

describe('the run-mode control speaks each locale (AWTD-1575)', () => {
  beforeEach(() => {
    global.fetch = vi.fn((url: string | URL | Request) => {
      const body = String(url).includes('/agent-modes')
        ? { modes: { claude: 'polling', openai: 'polling', copilot: 'polling', gemini: 'polling', codex: 'polling' } }
        : {}
      return Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response)
    }) as typeof fetch
  })

  it('finds the locale files', () => {
    expect(LOCALES).toContain('en')
    expect(LOCALES.length).toBeGreaterThanOrEqual(12)
  })

  it.each(LOCALES)('%s', async (locale) => {
    const messages = messagesFor(locale)
    const named: YourAgents = messages.settingsPages.aiAgents.yourAgents

    const { unmount } = render(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <AgentHub />
      </NextIntlClientProvider>,
    )
    await screen.findByText('Gemini')

    const row = document.querySelector('[data-agent-row="claude"]') as HTMLElement
    const [self, astrid] = within(row).getAllByRole('radio').map(el => el.textContent ?? '')
    expect(self).toContain(named.selfRuns)
    expect(astrid).toContain(named.astridRuns)
    // Nothing on the control is left in English where the locale has its own word.
    if (locale !== 'en') {
      expect(self).not.toContain('I run it')
      expect(astrid).not.toContain('Astrid runs it')
    }
    unmount()
  })
})
