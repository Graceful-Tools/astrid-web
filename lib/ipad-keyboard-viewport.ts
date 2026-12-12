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
