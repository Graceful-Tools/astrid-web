import type { Page } from '@playwright/test'

export const IPAD_USER_AGENT =
  'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

/** How much of the screen the stand-in keyboard covers. */
export const KEYBOARD_HEIGHT = 420

/**
 * Playwright has no software keyboard, so a stand-in visualViewport shrinks by the keyboard's
 * height when a text field takes focus, the way iPadOS reports it, and the document is scrolled as
 * iOS does to reveal the field. The layout viewport (innerHeight) does not change.
 */
export async function fakeIPadKeyboard(page: Page) {
  await page.addInitScript((height) => {
    const listeners: Record<string, Array<() => void>> = {}
    let keyboard = 0
    const vv = {
      get height() { return window.innerHeight - keyboard },
      get width() { return window.innerWidth },
      offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1,
      addEventListener(type: string, fn: () => void) { (listeners[type] ||= []).push(fn) },
      removeEventListener(type: string, fn: () => void) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn) },
    }
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
    document.addEventListener('focusin', (e) => {
      const tag = (e.target as HTMLElement).tagName
      if (tag !== 'INPUT' && tag !== 'TEXTAREA') return
      keyboard = height
      setTimeout(() => {
        // iOS also scrolls the document to bring the focused field above the keys.
        document.documentElement.scrollTop = 300
        ;(listeners.resize || []).forEach((f) => f())
        ;(listeners.scroll || []).forEach((f) => f())
      }, 50)
    })
  }, KEYBOARD_HEIGHT)
}
