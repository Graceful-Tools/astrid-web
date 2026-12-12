/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-837 — comments and chat draw as iOS does (UI convergence audit rows C1,
 * C4, C5, C7; register DS28, DS38): body text at type.comfortable.body in
 * text-primary, accent initials centred on the bubble, an agent's message in
 * agent-bubble with an agent-ink name and the sparkles badge, and iOS's
 * timestamp ("4:24 AM" today, "Nov 11, 4:24 AM" this year, with the year
 * before that).
 */
import fs from 'fs'
import path from 'path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import { MessageBubble, messageInitials } from '@/components/shared/MessageBubble'
import { formatMessageTimestamp } from '@/lib/i18n/date-format'

const base = { id: 'm1', isOwnMessage: false, createdAt: new Date('2026-09-26T12:00:00Z'), content: 'Hello' }

describe('ADEV-837 C7: formatMessageTimestamp follows iOS', () => {
  const now = new Date(2026, 11, 11, 18, 0)
  // Pin the clock, so "today" and "this year" are 2026-12-11 on any day the suite runs.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
  })
  afterEach(() => vi.useRealTimers())

  it('shows the time alone today', () => {
    expect(formatMessageTimestamp(new Date(2026, 11, 11, 4, 24), 'en', now)).toBe('4:24 AM')
  })

  it('measures today against the clock by default', () => {
    expect(formatMessageTimestamp(new Date(2026, 11, 11, 9, 5), 'en')).toBe('9:05 AM')
  })

  it('shows the day and time earlier this year', () => {
    expect(formatMessageTimestamp(new Date(2026, 10, 11, 16, 5), 'en', now)).toBe('Nov 11, 4:05 PM')
  })

  it('adds the year before this year', () => {
    expect(formatMessageTimestamp(new Date(2025, 10, 11, 16, 5), 'en', now)).toBe('Nov 11, 2025, 4:05 PM')
  })

  it('does not say "at"', () => {
    expect(formatMessageTimestamp(new Date(2026, 0, 2, 9, 0), 'en', now)).not.toContain(' at ')
  })
})

describe('ADEV-837 C4/DS38: initials, not one letter', () => {
  it('takes first and last initials of a name', () => {
    expect(messageInitials({ id: 'u', name: 'Jon Paris' })).toBe('JP')
  })

  it('draws them on the accent fill', () => {
    const { container } = render(<MessageBubble {...base} author={{ id: 'u', name: 'Jon Paris' }} />)
    const fallback = container.querySelector('.chat-avatar-initials')
    expect(fallback?.textContent).toBe('JP')
  })

  it('centres the avatar on the bubble', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'styles/components.css'), 'utf-8')
    expect(css).toMatch(/\.chat-bubble-row \{[^}]*items-center/)
    expect(css).toMatch(/\.chat-avatar-initials \{[^}]*background-color: rgb\(var\(--astrid-accent\)\)/)
  })
})

describe('ADEV-837 C1: comment text is body/primary', () => {
  it('renders the body in chat-bubble-text, not secondary at 14', () => {
    const { container } = render(<MessageBubble {...base} />)
    const body = container.querySelector('.chat-bubble-text')
    expect(body).not.toBeNull()
    expect(body?.className).not.toContain('theme-text-secondary')
    expect(body?.className).not.toMatch(/\btext-sm\b/)
  })

  it('reads the body type and text-primary tokens', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'styles/components.css'), 'utf-8')
    expect(css).toMatch(/\.chat-bubble-text \{[^}]*--astrid-type-comfortable-body-size[^}]*--astrid-text-primary/)
  })
})

describe('ADEV-837 C5/DS28: agent messages', () => {
  it('gives an agent agent-bubble, an agent-ink name and the sparkles badge', () => {
    const { container, getByTestId } = render(
      <MessageBubble {...base} author={{ id: 'ai-agent-claude', name: 'Claude Agent', isAIAgent: true }} />
    )
    expect(container.querySelector('.chat-bubble-agent')).not.toBeNull()
    expect(container.querySelector('.chat-bubble-other')).toBeNull()
    expect(container.querySelector('.chat-bubble-agent-name')?.textContent).toBe('Claude Agent')
    expect(getByTestId('agent-badge')).toBeTruthy()
  })

  it('leaves a person plain', () => {
    const { container, queryByTestId } = render(<MessageBubble {...base} author={{ id: 'u', name: 'Jon Paris' }} />)
    expect(container.querySelector('.chat-bubble-agent')).toBeNull()
    expect(queryByTestId('agent-badge')).toBeNull()
  })

  it('reads the agent tokens', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'styles/components.css'), 'utf-8')
    expect(css).toMatch(/\.chat-bubble\.chat-bubble-agent \{\s*background-color: rgb\(var\(--astrid-agent-bubble\)\)/)
    expect(css).toMatch(/\.chat-bubble-agent-name \{[^}]*--astrid-agent-ink/)
  })
})
