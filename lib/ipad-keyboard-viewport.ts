import { isIPadDevice } from '@/lib/layout-detection'

/**
 * iPad keyboards must overlay the page, not resize it (ADEV-859).
 *
 * The root layout asks for `interactive-widget=resizes-content` so an iPhone's fixed input
 * sits above the keyboard. iPadOS browsers honour it too, and there it squashes the layout
 * into whatever the keyboard leaves (docked), or leaves a dead band under the page (floating
 * keyboard). On iPad the keyboard overlays the content instead.
 */
export function applyIPadKeyboardViewport(doc: Document = document): boolean {
  if (!isIPadDevice()) return false
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  if (!meta) return false
  const content = meta.getAttribute('content') ?? ''
  const next = /interactive-widget\s*=/.test(content)
    ? content.replace(/interactive-widget\s*=\s*[^,;\s]+/, 'interactive-widget=overlays-content')
    : `${content}${content ? ', ' : ''}interactive-widget=overlays-content`
  if (next === content) return false
  meta.setAttribute('content', next)
  return true
}

/** Height of the keyboard (or any overlay) covering the bottom of the layout viewport. */
export function keyboardInsetFor(layoutHeight: number, vv: { height: number; offsetTop: number }): number {
  return Math.max(0, Math.round(layoutHeight - vv.height - vv.offsetTop))
}

/**
 * The layout viewport's height. Not `innerHeight`: on an iPad in portrait that loses the keyboard's
 * height while the visualViewport events fire and gets it back with no event, so the inset came out
 * 0 and stayed there (ADEV-1670). jsdom has no layout and reports 0, hence the fallback.
 */
function layoutViewportHeight(win: Window): number {
  return win.document.documentElement.clientHeight || win.innerHeight
}

/**
 * Where the visible part of the window ends, for a caller that measures in JavaScript; the stylesheet
 * reads `--keyboard-inset`. The smaller of the two, because `innerHeight` may or may not have lost the
 * keyboard's height already. Off iPad the page itself is resized, or pinch zoom shrinks the viewport.
 */
export function heightAboveKeyboard(win: Window = window): number {
  const vv = win.visualViewport
  return vv && isIPadDevice() ? Math.min(win.innerHeight, Math.round(vv.height + vv.offsetTop)) : win.innerHeight
}

/**
 * The docked details panel shrinks when the keyboard rises, after the focus-time scroll has run,
 * so the focused field (list search, title, subtask) can end up out of sight (ADEV-1201).
 * Scroll it back into view once the inset is known.
 */
function revealFocusedPanelField(doc: Document) {
  const el = doc.activeElement as HTMLElement | null
  if (!el || !el.closest?.('[data-task-detail-scroll]')) return
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

/**
 * With the keyboard overlaying the page (above), the foot-of-column add bar sits under the keys,
 * so iOS scrolls the whole page up to reveal it and the title bar leaves the screen (ADEV-1177).
 * Publish the keyboard height as `--keyboard-inset` (`.app-container` shrinks by it, so only the
 * task list gets shorter) and put the page back at the top. Returns a cleanup, or null off iPad.
 */
export function trackIPadKeyboardInset(win: Window = window): (() => void) | null {
  const vv = win.visualViewport
  if (!isIPadDevice() || !vv) return null
  const root = win.document.documentElement
  const update = () => {
    const inset = keyboardInsetFor(layoutViewportHeight(win), vv)
    root.style.setProperty('--keyboard-inset', `${inset}px`)
    if (win.scrollY !== 0 || win.scrollX !== 0) win.scrollTo(0, 0)
    revealFocusedPanelField(win.document)
  }
  vv.addEventListener('resize', update)
  vv.addEventListener('scroll', update)
  update()
  return () => {
    vv.removeEventListener('resize', update)
    vv.removeEventListener('scroll', update)
    root.style.removeProperty('--keyboard-inset')
  }
}
