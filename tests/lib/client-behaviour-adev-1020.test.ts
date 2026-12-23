import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shouldPreventAutoFocus } from '@/lib/layout-detection'

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

function stubDevice(userAgent: string, maxTouchPoints: number, innerWidth: number) {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints })
  vi.stubGlobal('window', { navigator: { userAgent, maxTouchPoints }, innerWidth, ontouchstart: null })
}

describe('ADEV-1020 W12: auto-focus is held back on iOS only', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('does not hold it back on a narrow touch Android window', () => {
    stubDevice('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile', 5, 400)
    expect(shouldPreventAutoFocus()).toBe(false)
  })

  it('does not hold it back on a narrow touch Windows window', () => {
    stubDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130', 10, 600)
    expect(shouldPreventAutoFocus()).toBe(false)
  })

  it('holds it back on an iPhone', () => {
    stubDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5, 390)
    expect(shouldPreventAutoFocus()).toBe(true)
  })

  it('holds it back on an iPad that reports as a Mac', () => {
    stubDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5, 1024)
    expect(shouldPreventAutoFocus()).toBe(true)
  })
})

describe('ADEV-1020 W20: one coarse-pointer subscription', () => {
  it.each([
    'components/shared/RichTextInput.tsx',
    'components/TaskManager/Header/TaskViewToggle.tsx',
    'components/board-column.tsx',
  ])('%s asks useCoarsePointer instead of matchMedia', (file) => {
    const src = read(file)
    expect(src).not.toContain('(pointer: coarse)")')
    expect(src).not.toContain("matchMedia('(pointer: coarse)')")
    expect(src).toContain('useCoarsePointer')
  })
})

describe('ADEV-1020 W3: the phone footer composer carries the list it posts to', () => {
  it('passes layoutType and listMetadata like the inline composer', () => {
    const src = read('components/TaskManagerView.tsx')
    const at = src.indexOf('showMobileFooterAddTask({ isMobile')
    expect(at).toBeGreaterThan(0)
    const mount = src.slice(at, at + 700)
    expect(mount).toContain('layoutType=')
    expect(mount).toContain('listMetadata=')
  })
})
