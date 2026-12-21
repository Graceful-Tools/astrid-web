import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getLayoutType, isCoarsePointer, layoutTypeForWidth } from '@/lib/layout-detection'
import { SIZE_CLASS_REGULAR_MIN_WIDTH, SIZE_CLASS_WIDE_MIN_WIDTH, sizeClassForWidth } from '@/lib/design/layout-tokens'
import {
  AUTOSAVE_DEBOUNCE_MS,
  COPY_FEEDBACK_MS,
  LONG_PRESS_MS,
  LONG_PRESS_SLOP_PX,
  SAVED_FEEDBACK_MS,
  SEARCH_DEBOUNCE_MS,
} from '@/lib/touch-timing'

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

function stubWindow(userAgent: string, innerWidth: number, coarse = false) {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: coarse ? 5 : 0 })
  vi.stubGlobal('window', {
    navigator: { userAgent, maxTouchPoints: coarse ? 5 : 0 },
    innerWidth,
    matchMedia: (q: string) => ({ matches: coarse && q.includes('pointer: coarse') }),
  })
}

// ADEV-1033 (ADEV-1021, EXCEPTIONS.md W1, W5, W13, W14): core's size class and timing tokens.
describe('ADEV-1033: one size-class definition', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reads the thresholds from core: 744 and 1100', () => {
    expect(SIZE_CLASS_REGULAR_MIN_WIDTH).toBe(744)
    expect(SIZE_CLASS_WIDE_MIN_WIDTH).toBe(1100)
    expect(sizeClassForWidth(743)).toBe('compact')
    expect(sizeClassForWidth(744)).toBe('regular')
    expect(sizeClassForWidth(1099)).toBe('regular')
    expect(sizeClassForWidth(1100)).toBe('wide')
  })

  it('width alone decides the layout, whatever the user agent says', () => {
    const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
    const desktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130'
    stubWindow(phone, 900)
    expect(getLayoutType()).toBe('tablet-2-column')
    stubWindow(desktop, 600)
    expect(getLayoutType()).toBe('mobile-1-column')
    stubWindow('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Mobile/15E148', 1194)
    expect(getLayoutType()).toBe('computer-3-column')
    expect(layoutTypeForWidth(800)).toBe('tablet-2-column')
  })

  it('a narrowed desktop window has the compact layout and no touch gestures', () => {
    stubWindow('Mozilla/5.0 (X11; Linux x86_64) Chrome/130', 500, false)
    expect(getLayoutType()).toBe('mobile-1-column')
    expect(isCoarsePointer()).toBe(false)
  })

  it('a finger is a coarse pointer whatever the user agent', () => {
    stubWindow('Mozilla/5.0 (X11; Linux x86_64) Chrome/130', 1300, true)
    expect(isCoarsePointer()).toBe(true)
  })

  it.each([
    'components/task-detail.tsx',
    'components/task-detail/CommentSection.tsx',
    'hooks/useTaskManagerLayout.ts',
  ])('%s gates touch gestures on the pointer, not the user agent', (file) => {
    const src = read(file)
    expect(src).not.toContain('isMobileDevice')
    expect(src).toContain('isCoarsePointer')
  })

  it('the stylesheet breakpoints equal the tokens', () => {
    const css = read('styles/components.css')
    expect(css).not.toMatch(/max-width: 768px/)
    expect(css).toContain(`@media (max-width: ${SIZE_CLASS_REGULAR_MIN_WIDTH - 1}px)`)
    expect(css).toContain(`@media (min-width: ${SIZE_CLASS_WIDE_MIN_WIDTH}px)`)
  })

  it.each([
    ['hooks/use-layout-type.ts', /\b(768|1200|910)\b/],
    ['components/public-lists-browser.tsx', /innerWidth < 768/],
    ['components/task-detail/TaskDetailDescriptionRow.tsx', /max-width: 767px/],
    ['lib/layout-detection.ts', /\b(910|1100)\b/],
  ])('%s restates no breakpoint of its own', (file, literal) => {
    expect(read(file)).not.toMatch(literal)
  })
})

describe('ADEV-1033: timing and gesture tokens', () => {
  it('are the iOS values from core', () => {
    expect(LONG_PRESS_MS).toBe(500)
    expect(LONG_PRESS_SLOP_PX).toBe(10)
    expect(SEARCH_DEBOUNCE_MS).toBe(300)
    expect(AUTOSAVE_DEBOUNCE_MS).toBe(300)
    expect(COPY_FEEDBACK_MS).toBe(2000)
    expect(SAVED_FEEDBACK_MS).toBe(1000)
  })

  it.each([
    'components/github-copilot-mcp-setup.tsx',
    'components/agent-credentials-card.tsx',
    'components/custom-agent-manager.tsx',
    'components/webhook-settings-manager.tsx',
    'components/Settings/SomethingElseConnections.tsx',
    'components/agent-runtime-settings.tsx',
    'components/oauth-app-manager.tsx',
    'hooks/task-detail/useTaskShareLink.ts',
  ])('%s takes the copy-feedback delay from the token', (file) => {
    const src = read(file)
    expect(src).not.toMatch(/\), 2000\)/)
    expect(src).toContain('COPY_FEEDBACK_MS')
  })

  it.each([
    'components/list-admin/ListColorSection.tsx',
    'components/list-settings/ListAgentsSettings.tsx',
  ])('%s takes the autosave debounce from the token', (file) => {
    const src = read(file)
    expect(src).not.toMatch(/(CUSTOM_)?SAVE_DELAY_MS = \d+/)
    expect(src).toContain('AUTOSAVE_DEBOUNCE_MS')
  })

  it('the sidebar press slop is the token, not its own 10', () => {
    const src = read('components/TaskManager/Sidebar/SidebarContextMenu.tsx')
    expect(src).not.toContain('MOVE_TOLERANCE_PX')
    expect(src).toContain('LONG_PRESS_SLOP_PX')
  })

  it('the main list pane has no parallax (iOS has none)', () => {
    const src = read('components/TaskManager/MainContent/MainContent.tsx')
    expect(src).not.toContain('translateX(-15%)')
    expect(src).not.toContain('isShowingTaskDetail')
  })
})
