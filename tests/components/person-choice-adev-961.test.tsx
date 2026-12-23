/**
 * ADEV-961 — one row for a person or agent in a "who" picker.
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

vi.mock('@/lib/i18n/client', () => ({ useTranslations: () => ({ t: (k: string) => k }) }))

import { PersonChoice } from '@/components/person-choice'

const sam = { id: 'sam', name: 'Sam One', email: 'sam@example.com' }
const idleAgent = { id: 'bot', name: 'Codex', email: 'codex@example.com', isAIAgent: true, isConnected: false }

describe('PersonChoice (ADEV-961)', () => {
  for (const size of ['sheet', 'menu'] as const) {
    it(`${size}: shows the name, the shared initials and the caller's detail line`, () => {
      render(<PersonChoice user={sam} size={size} detail="sam@example.com" />)
      expect(screen.getByText('Sam One')).toBeTruthy()
      expect(screen.getByText('SO')).toBeTruthy()
      expect(screen.getByText('sam@example.com')).toBeTruthy()
    })

    it(`${size}: an agent with no connection says so and links to Connect, whatever detail was passed`, () => {
      render(<PersonChoice user={idleAgent} size={size} detail="profilePage.aiAgent" />)
      expect(screen.getByText(/settingsPages\.aiAgents\.hub\.notConnected/)).toBeTruthy()
      expect(screen.queryByText('profilePage.aiAgent')).toBeNull()
      const link = screen.getByRole('link', { name: 'tasks.agentConnectToUse' })
      expect(link.getAttribute('href')).toBe('/settings/agents-connections')
    })
  }

  it('a tap on Connect does not reach the row around it', () => {
    const onRowClick = vi.fn()
    render(
      <div onClick={onRowClick}>
        <PersonChoice user={idleAgent} size="menu" />
      </div>,
    )
    fireEvent.click(screen.getByRole('link', { name: 'tasks.agentConnectToUse' }))
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('menu size never clips the line that holds the Connect link', () => {
    render(<PersonChoice user={idleAgent} size="menu" />)
    const line = screen.getByRole('link', { name: 'tasks.agentConnectToUse' }).parentElement
    expect(line?.className).not.toMatch(/\btruncate\b/)
  })

  it('falls back to the email when there is no name', () => {
    render(<PersonChoice user={{ id: 'x', name: null, email: 'amy@example.com' }} size="sheet" />)
    expect(screen.getByText('amy@example.com')).toBeTruthy()
    expect(screen.getByText('AM')).toBeTruthy()
  })
})
