/**
 * ADEV-1208 — the iPad app swipes a task row left to Delete; tablet web mounted the swipe only for
 * the one-column phone layout. Any touchscreen layout gets it; a mouse-only desktop does not.
 */
import { describe, expect, it } from 'vitest'
import { taskDragCapability, taskRowSwipes } from '@/lib/touch-drag-sort'

describe('ADEV-1208 task row swipe gate', () => {
  it('a phone layout swipes', () => {
    const dragCapability = taskDragCapability({ isMobileLayout: true, hasPhoneUserAgent: true, isTablet: false, hasTouch: true })
    expect(taskRowSwipes({ isMobile: true, dragCapability })).toBe(true)
  })
  it('a touch tablet swipes', () => {
    const dragCapability = taskDragCapability({ isMobileLayout: false, hasPhoneUserAgent: true, isTablet: true, hasTouch: true })
    expect(taskRowSwipes({ isMobile: false, dragCapability })).toBe(true)
  })
  it('a desktop window narrowed to tablet width, with no touchscreen, does not', () => {
    const dragCapability = taskDragCapability({ isMobileLayout: false, hasPhoneUserAgent: false, isTablet: true, hasTouch: false })
    expect(taskRowSwipes({ isMobile: false, dragCapability })).toBe(false)
  })
})
