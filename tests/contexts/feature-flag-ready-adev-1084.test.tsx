/**
 * ADEV-1084: flags read as off until they load, so a caller that closes a board for "project_mode is off"
 * must wait for isReady. A session still loading is not an answer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const session = vi.hoisted(() => ({ value: { data: null as unknown, status: 'loading' as string } }))
vi.mock('next-auth/react', () => ({ useSession: () => session.value }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))

import { FeatureFlagProvider, useFeatureFlags } from '@/contexts/feature-flag-context'

function Probe() {
  const { isReady } = useFeatureFlags()
  return <div data-testid="ready">{String(isReady)}</div>
}

describe('FeatureFlagProvider isReady (ADEV-1084)', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('is false while the session is loading', () => {
    session.value = { data: null, status: 'loading' }
    render(<FeatureFlagProvider><Probe /></FeatureFlagProvider>)
    expect(screen.getByTestId('ready').textContent).toBe('false')
  })

  it('is true once the person is known to be signed out', () => {
    session.value = { data: null, status: 'unauthenticated' }
    render(<FeatureFlagProvider><Probe /></FeatureFlagProvider>)
    expect(screen.getByTestId('ready').textContent).toBe('true')
  })
})
