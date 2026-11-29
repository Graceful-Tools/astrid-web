/**
 * ADEV-439: the rotate-secret picker offers revoke now / 1 hour / 24 hours, and
 * the choice is what the rotate request carries.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({ t: (key: string) => key }),
}))

import { OAuthRotateSecretButton } from '@/components/oauth-rotate-secret-dialog'
import { rotateRequestBody, SECRET_OVERLAP_OPTIONS } from '@/lib/oauth/secret-overlap-options'

describe('ADEV-439 rotate overlap picker', () => {
  it('offers now, 1 hour and 24 hours', () => {
    expect(SECRET_OVERLAP_OPTIONS.map(o => o.hours)).toEqual([0, 1, 24])
  })

  it('sends the chosen overlap in the request body', () => {
    expect(JSON.parse(rotateRequestBody(1))).toEqual({ overlapHours: 1 })
    expect(JSON.parse(rotateRequestBody(0))).toEqual({ overlapHours: 0 })
  })

  it('passes the picked overlap to onRotate', () => {
    const onRotate = vi.fn()
    render(<OAuthRotateSecretButton onRotate={onRotate} />)
    fireEvent.click(screen.getByText('settingsPages.apiAccess.apps.regenerate'))
    fireEvent.click(screen.getByText('settingsPages.apiAccess.apps.rotate.hour'))
    expect(onRotate).toHaveBeenCalledWith(1)
  })
})
