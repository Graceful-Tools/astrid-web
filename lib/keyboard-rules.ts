/**
 * Core's keyboard rules for composers (docs/CONTRACTS.md → Interaction and motion → Keyboard,
 * ADEV-1092). Pure, so the rules are tested without a keyboard; the web-only mechanics
 * (visualViewport, autofocus suppression) stay in layout-detection.ts (EXCEPTIONS X2 / W12).
 */
import { GESTURE } from '@/lib/design/gesture-tokens'

/**
 * Return in the composer adds the task and keeps the keyboard up for the next one. Return on an
 * empty field closes the keyboard instead.
 */
export function returnClosesKeyboard(draft: string): boolean {
  return draft.trim().length === 0
}

/** A downward drag of more than `gesture.keyboard-dismiss-drag` unfocuses the composer. */
export function isKeyboardDismissDrag(startY: number, currentY: number): boolean {
  return currentY - startY > GESTURE.keyboardDismissDrag
}
