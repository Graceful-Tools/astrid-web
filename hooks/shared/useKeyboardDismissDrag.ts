import { useCallback, useRef } from 'react'
import type { TouchEvent } from 'react'
import { isKeyboardDismissDrag } from '@/lib/keyboard-rules'

/**
 * Touch handlers for a composer: a downward drag past `gesture.keyboard-dismiss-drag`
 * blurs the focused field, as it does on iOS (ADEV-1092).
 */
export function useKeyboardDismissDrag() {
  const startY = useRef<number | null>(null)

  const onTouchStart = useCallback((e: TouchEvent) => {
    startY.current = e.touches[0]?.clientY ?? null
  }, [])

  const onTouchMove = useCallback((e: TouchEvent) => {
    const start = startY.current
    const y = e.touches[0]?.clientY
    if (start === null || y === undefined) return
    if (!isKeyboardDismissDrag(start, y)) return
    startY.current = null
    const active = document.activeElement
    if (active instanceof HTMLElement && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
      active.blur()
    }
  }, [])

  const onTouchEnd = useCallback(() => {
    startY.current = null
  }, [])

  return { onTouchStart, onTouchMove, onTouchEnd }
}
