// ADEV-1092: core's keyboard rules for composers.
import { describe, it, expect } from 'vitest'
import { returnClosesKeyboard, isKeyboardDismissDrag } from '@/lib/keyboard-rules'

describe('ADEV-1092 keyboard rules', () => {
  it('return on an empty or blank field closes the keyboard; with text it adds', () => {
    expect(returnClosesKeyboard('')).toBe(true)
    expect(returnClosesKeyboard('  \n')).toBe(true)
    expect(returnClosesKeyboard('buy milk')).toBe(false)
  })

  it('dismisses only past gesture.keyboard-dismiss-drag (10), downward', () => {
    expect(isKeyboardDismissDrag(100, 110)).toBe(false)
    expect(isKeyboardDismissDrag(100, 111)).toBe(true)
    expect(isKeyboardDismissDrag(100, 80)).toBe(false)
  })
})
