/**
 * Unified Layout Detection System
 *
 * This module provides centralized device and layout detection logic
 * used throughout the application to determine optimal UI layouts.
 */

import { sizeClassForWidth, type SizeClass } from '@/lib/design/layout-tokens'

/** One per size class (core's `layout.size-class`): width decides it, never the user agent. */
export type LayoutType =
  | 'mobile-1-column'    // compact: under the regular threshold
  | 'tablet-2-column'    // regular: from the regular threshold up to the wide one
  | 'computer-3-column'  // wide: from the wide threshold up

const LAYOUT_TYPE_BY_SIZE_CLASS: Record<SizeClass, LayoutType> = {
  compact: 'mobile-1-column',
  regular: 'tablet-2-column',
  wide: 'computer-3-column',
}

export type DeviceType = 'mobile' | 'tablet' | 'computer'
export type ColumnCount = 1 | 2 | 3

/**
 * Detect if the current device is a mobile phone
 */
export function isMobileDevice(): boolean {
  if (typeof window === 'undefined') return false

  return (
    window.navigator.userAgent.includes('Mobile') ||
    window.navigator.userAgent.includes('Android') ||
    /iPhone|iPod/.test(window.navigator.userAgent)
  )
}

/**
 * Whether the primary pointer is a finger, as `@media (pointer: coarse)` decides it. Touch
 * gestures (swipe back, pull-to-refresh, touch drag) go by this, never by the user agent or the
 * width (ADEV-1021, EXCEPTIONS.md W1): a narrowed desktop window has the compact layout and no
 * finger, and a desktop-width iPad has a finger and the wide layout.
 */
export function isCoarsePointer(): boolean {
  if (typeof window === 'undefined') return false
  return window.matchMedia?.('(pointer: coarse)').matches === true
}

/**
 * Detect if the current device is an iPad
 */
export function isIPadDevice(): boolean {
  if (typeof window === 'undefined') return false

  return (
    /iPad/.test(window.navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))
  )
}

/**
 * Get the current window width, with fallback for SSR
 */
export function getWindowWidth(): number {
  return typeof window !== 'undefined' ? window.innerWidth : 1200
}

/** The layout a window of this width shows (ADEV-1021): core's size class, nothing else. */
export function layoutTypeForWidth(width: number): LayoutType {
  return LAYOUT_TYPE_BY_SIZE_CLASS[sizeClassForWidth(width)]
}

/** The current layout type, from the window width alone. */
export function getLayoutType(): LayoutType {
  return layoutTypeForWidth(getWindowWidth())
}

/**
 * Extract device type from layout type
 */
export function getDeviceType(layoutType?: LayoutType): DeviceType {
  const layout = layoutType || getLayoutType()

  if (layout.startsWith('mobile-')) return 'mobile'
  if (layout.startsWith('tablet-')) return 'tablet'
  return 'computer'
}

/**
 * Extract column count from layout type
 */
export function getColumnCount(layoutType?: LayoutType): ColumnCount {
  const layout = layoutType || getLayoutType()

  if (layout.endsWith('-1-column')) return 1
  if (layout.endsWith('-2-column')) return 2
  return 3
}

/**
 * Check if current layout is a single column view
 */
export function is1ColumnView(layoutType?: LayoutType): boolean {
  return getColumnCount(layoutType) === 1
}

/**
 * Check if current layout is a two column view
 */
export function is2ColumnView(layoutType?: LayoutType): boolean {
  return getColumnCount(layoutType) === 2
}

/**
 * Check if current layout is a three column view
 */
export function is3ColumnView(layoutType?: LayoutType): boolean {
  return getColumnCount(layoutType) === 3
}

/**
 * Check if hamburger menu should be shown (for layouts with limited space)
 */
export function shouldShowHamburgerMenu(layoutType?: LayoutType): boolean {
  const layout = layoutType || getLayoutType()
  return layout !== 'computer-3-column'
}

// ===== MOBILE FORM INTERACTION HELPERS =====

/**
 * Enhanced mobile device detection that includes iPhone/iPod specifically
 */
export function isMobilePhoneDevice(): boolean {
  if (typeof window === 'undefined') return false

  return (
    window.navigator.userAgent.includes('Mobile') ||
    window.navigator.userAgent.includes('Android') ||
    /iPhone|iPod/.test(window.navigator.userAgent)
  )
}

/**
 * Detect if device is a touch device
 */
export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false
  return 'ontouchstart' in window || navigator.maxTouchPoints > 0
}

/**
 * Enhanced device detection for form interactions
 * Combines multiple signals to determine if special mobile form handling is needed
 */
export function needsMobileFormHandling(): boolean {
  if (typeof window === 'undefined') return false

  const userAgent = window.navigator.userAgent
  const hasTouch = isTouchDevice()
  const isSmallScreen = window.innerWidth <= 768
  const isMobileUA = /Mobile|Android|iPhone|iPod|BlackBerry|Opera Mini/i.test(userAgent)

  return isMobileUA || (hasTouch && isSmallScreen) || isIPadDevice()
}

/**
 * Check if current environment needs special iOS form handling
 */
export function needsIOSFormHandling(): boolean {
  if (typeof window === 'undefined') return false

  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))
  )
}

/**
 * Get appropriate keyboard detection threshold based on device
 */
export function getKeyboardDetectionThreshold(): number {
  // iPad needs a lower threshold due to different keyboard behavior
  return isIPadDevice() ? 100 : 150
}

/**
 * Check if auto-focus should be prevented on current device
 * iOS only (ADEV-1020, W12): Safari needs a user gesture to raise the keyboard.
 * A narrow touch window elsewhere (Android, a touch laptop) focuses fine.
 */
export function shouldPreventAutoFocus(): boolean {
  return needsIOSFormHandling()
}

/**
 * Check if aggressive keyboard protection is needed
 * Some devices (especially iPad) need extra protection against accidental form dismissal
 */
export function needsAggressiveKeyboardProtection(): boolean {
  return isIPadDevice()
}

/**
 * Check if touch events should be ignored during keyboard interactions
 */
export function shouldIgnoreTouchDuringKeyboard(): boolean {
  return isIPadDevice()
}

/**
 * Check if special scroll-into-view handling is needed for form inputs
 */
export function needsScrollIntoViewHandling(): boolean {
  return needsIOSFormHandling()
}

/**
 * Get focus time threshold for preventing accidental dismissals (in milliseconds)
 */
export function getFocusProtectionThreshold(): number {
  // iPad needs longer protection due to touch interaction patterns
  return isIPadDevice() ? 500 : 300
}