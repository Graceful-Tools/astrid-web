/** ADEV-983: the screenshot plan a visible change owes its task. */
import { describe, expect, it } from 'vitest'

import { parseUiShotsArgs, planShots, slugForRoute } from '@/scripts/lib/ui-shots'

describe('ui:shots plan (ADEV-983)', () => {
  it('shoots every route at phone, iPad and desktop, sidebar open and collapsed', () => {
    const args = parseUiShotsArgs(['/lists/abc', '--task', 'ADEV-1'])
    const files = planShots(args).map(s => s.file)
    expect(files).toContain('lists-abc-ipad-sidebar-collapsed.png')
    expect(files).toContain('lists-abc-desktop-sidebar-open.png')
    expect(files).toContain('lists-abc-phone-sidebar-open.png')
    // A phone's sidebar is a drawer, so "collapsed" is the same picture as "open".
    expect(files).not.toContain('lists-abc-phone-sidebar-collapsed.png')
    expect(args.task).toBe('ADEV-1')
  })

  it('refuses no routes, unknown widths and routes without a slash', () => {
    expect(() => parseUiShotsArgs([])).toThrow(/Usage/)
    expect(() => parseUiShotsArgs(['/x', '--widths', 'watch'])).toThrow(/Unknown width/)
    expect(() => parseUiShotsArgs(['lists'])).toThrow(/must start with/)
  })

  it('names the home route and strips query strings', () => {
    expect(slugForRoute('/')).toBe('home')
    expect(slugForRoute('/projects/p1?view=board')).toBe('projects-p1')
  })
})
