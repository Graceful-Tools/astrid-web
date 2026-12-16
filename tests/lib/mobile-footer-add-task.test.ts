import { describe, expect, it } from 'vitest'
import { showMobileFooterAddTask } from '@/lib/mobile-footer-add-task'

const base = {
  isMobile: true,
  mobileView: 'list',
  isSettingsActive: false,
  isChatActive: false,
  isBoardMode: false,
  showMobileSidebar: false,
}

describe('ADEV-925 showMobileFooterAddTask', () => {
  it('shows on the plain mobile list', () => {
    expect(showMobileFooterAddTask(base)).toBe(true)
  })

  it('is hidden over an open project board or board view', () => {
    expect(showMobileFooterAddTask({ ...base, isBoardMode: true })).toBe(false)
  })

  it('is hidden on desktop, in chat, settings, detail and the sidebar', () => {
    expect(showMobileFooterAddTask({ ...base, isMobile: false })).toBe(false)
    expect(showMobileFooterAddTask({ ...base, isChatActive: true })).toBe(false)
    expect(showMobileFooterAddTask({ ...base, isSettingsActive: true })).toBe(false)
    expect(showMobileFooterAddTask({ ...base, mobileView: 'detail' })).toBe(false)
    expect(showMobileFooterAddTask({ ...base, showMobileSidebar: true })).toBe(false)
  })
})
