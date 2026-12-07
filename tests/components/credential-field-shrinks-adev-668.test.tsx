/**
 * ADEV-668 — the rotated-secret dialog was too wide: Copy and Done sat outside the modal.
 *
 * The value is `truncate` (nowrap) inside a grid child; both default to min-width:auto, so a long
 * secret widened the dialog instead of truncating. jsdom does no layout, so this pins the
 * `min-w-0` classes that let the field shrink.
 */

import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { CredentialField } from '@/components/credential-field'

describe('CredentialField (ADEV-668)', () => {
  it('lets the wrapper and the value shrink so a long secret truncates inside the dialog', () => {
    const secret = 'astrid_secret_' + 'x'.repeat(200)
    const { container } = render(
      <CredentialField label="Client secret" value={secret} field="f" copiedField={null} onCopy={() => {}} sensitive />
    )
    expect((container.firstElementChild as HTMLElement).className).toContain('min-w-0')
    const code = container.querySelector('code') as HTMLElement
    expect(code.className).toContain('min-w-0')
    expect(code.className).toContain('truncate')
    expect(code.textContent).toBe(secret)
  })
})
