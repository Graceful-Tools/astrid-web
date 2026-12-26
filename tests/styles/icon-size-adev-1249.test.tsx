/**
 * @vitest-environment jsdom
 *
 * ADEV-1249: an icon inside a Button or a menu item is the size it asks for.
 *
 * The shared classes said `[&_svg]:size-4`, a class and an element, which beats `w-6` alone. Every
 * icon in a Button came out 16 px whatever its own class said, so two rounds of "make the header
 * icons bigger" changed nothing on screen. The default has to weigh nothing (`:where`).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { buttonVariants } from '@/components/ui/button'
import { FilterCircleIcon, HEADER_ICON } from '@/components/ui/header-icons'
import { SidebarToggleButton } from '@/components/TaskManager/Sidebar/SidebarToggleButton'
import { TaskFieldRow } from '@/components/task-detail/TaskFieldRow'
import { compileClasses } from './compile-tailwind'

const menuSource = readFileSync('components/ui/dropdown-menu.tsx', 'utf8')
const sizing = (text: string) => [...new Set(text.match(/\[[^\s"]*svg[^\s"]*\]:size-[\d.]+/g) ?? [])]

describe('ADEV-1249 icon sizes', () => {
  it.each([
    ['Button', sizing(buttonVariants())],
    ['dropdown menu', sizing(menuSource)],
  ])('%s gives an icon a default size its own class can override', async (_name, classes) => {
    expect(classes).toHaveLength(1)
    const css = await compileClasses(classes)
    const selector = [...css.matchAll(/([^{}\n]+)\{([^{}]*)\}/g)].find((rule) => rule[1].includes('svg') && /size-4/.test(rule[1]) && /\bwidth:/.test(rule[2]))![1].trim()
    expect(selector).toMatch(/^:where\(.*svg\)$/)
  }, 60_000)

  it('a task detail row draws its icon at 20 px', () => {
    const { getByLabelText } = render(<TaskFieldRow label="Assignee" icon={<FilterCircleIcon />}>x</TaskFieldRow>)
    expect(getByLabelText('Assignee')).toHaveClass('[&_svg]:size-5')
  })

  it('header icons are 24 px boxes, the size iOS draws them', () => {
    expect(HEADER_ICON).toBe('w-6 h-6')
    const { container } = render(<><SidebarToggleButton collapsed onToggle={() => {}} /><FilterCircleIcon className={HEADER_ICON} /></>)
    for (const svg of container.querySelectorAll('svg')) expect(svg).toHaveClass('w-6', 'h-6')
  })
})
