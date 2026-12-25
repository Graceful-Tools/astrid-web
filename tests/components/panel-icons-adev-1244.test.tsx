/**
 * @vitest-environment jsdom
 *
 * ADEV-1244: web draws the iPad app's panel icons — the sidebar's on the left,
 * the messages pane's mirror on the right — open or closed.
 */
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { PanelIcon } from '@/components/ui/panel-icon'
import { SidebarToggleButton, ChatPaneToggleButton } from '@/components/TaskManager/Sidebar/SidebarToggleButton'

describe('ADEV-1244 panel icons', () => {
  it('mirrors the filled rail between sides', () => {
    const left = render(<PanelIcon side="left" />).container.querySelectorAll('rect')
    const right = render(<PanelIcon side="right" />).container.querySelectorAll('rect')
    expect(left).toHaveLength(2)
    const num = (el: Element, attr: string) => Number(el.getAttribute(attr))
    const gapLeft = num(left[1], 'x') - num(left[0], 'x')
    const gapRight = num(right[0], 'x') + num(right[0], 'width') - (num(right[1], 'x') + num(right[1], 'width'))
    expect(gapRight).toBe(gapLeft)
  })

  it('uses the same icon open and closed', () => {
    for (const collapsed of [true, false]) {
      const a = render(<SidebarToggleButton collapsed={collapsed} onToggle={() => {}} />).container
      const b = render(<ChatPaneToggleButton collapsed={collapsed} onToggle={() => {}} />).container
      expect(a.querySelector('[data-panel-icon="left"]')).not.toBeNull()
      expect(b.querySelector('[data-panel-icon="right"]')).not.toBeNull()
    }
  })
})
