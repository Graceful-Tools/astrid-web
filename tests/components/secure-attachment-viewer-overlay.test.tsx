/**
 * ADEV-883: closing a comment attachment's viewer closed the task details too.
 *
 * The viewer is portaled to document.body, outside the task panel. TaskManagerView
 * closes the panel on any mousedown outside it unless the target is inside
 * `.modal, .popover, [role="dialog"], [role="menu"]`, so the viewer overlay must
 * identify itself as a dialog or its close click reads as an outside click.
 */
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { SecureAttachmentViewer } from '@/components/secure-attachment-viewer'

describe('SecureAttachmentViewer overlay (ADEV-883)', () => {
  it('is a dialog, so the task panel outside-click handler ignores it', () => {
    const { container } = render(
      <SecureAttachmentViewer
        fileId="f1"
        fileName="photo.png"
        directFile={{ url: 'https://files.example/photo.png', mimeType: 'image/png', fileSize: 10 }}
      />,
    )
    fireEvent.click(container.querySelector('.cursor-pointer')!)
    const closeButton = screen.getByTitle(/Close/)
    expect(closeButton.closest('.modal, .popover, [role="dialog"], [role="menu"]')).not.toBeNull()
  })
})
