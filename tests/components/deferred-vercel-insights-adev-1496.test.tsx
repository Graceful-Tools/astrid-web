/**
 * ADEV-1496: Vercel Analytics and Speed Insights load after hydration. Both must still mount.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('@vercel/analytics/next', () => ({ Analytics: () => <i data-testid="analytics" /> }))
vi.mock('@vercel/speed-insights/next', () => ({ SpeedInsights: () => <i data-testid="speed-insights" /> }))

import { DeferredVercelInsights } from '@/components/deferred-vercel-insights'

describe('DeferredVercelInsights (ADEV-1496)', () => {
  it('mounts both collectors once their chunks arrive', async () => {
    render(<DeferredVercelInsights />)
    expect(await screen.findByTestId('analytics')).toBeInTheDocument()
    expect(await screen.findByTestId('speed-insights')).toBeInTheDocument()
  })
})
