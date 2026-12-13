import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { SecureAttachmentViewer } from '@/components/secure-attachment-viewer'

// ADEV-897: attachment thumbnails rendered solid black. The hover overlay used
// `bg-black bg-opacity-0 group-hover:bg-opacity-30`, and Tailwind 4 removed the
// `bg-opacity-*` utilities, so `bg-black` painted opaque over the image.
describe('attachment thumbnail hover overlay (ADEV-897)', () => {
  it('does not paint an opaque black layer over the image', () => {
    const { container } = render(
      <SecureAttachmentViewer
        fileId="f1"
        fileName="shot.png"
        directFile={{ url: 'https://files.example/shot.png', mimeType: 'image/png', fileSize: 10 }}
      />
    )
    const overlay = container.querySelector('.rounded-lg.absolute.inset-0.flex:not(.bg-theme-tertiary)')
    expect(overlay).not.toBeNull()
    const classes = overlay!.className.split(/\s+/)
    expect(classes).not.toContain('bg-black')
    expect(classes.some((c) => c.startsWith('bg-opacity-'))).toBe(false)
  })
})
