/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-834 — web's primitives on the accent (UI convergence audit ADEV-824, rows P1-P4 and P7).
 *
 * Web read as another product because its shadcn primitives drew `bg-primary`, which here is the
 * text colour (black in Light, white in Dark), on a 10 px radius no other client uses. Each row is
 * "follow iOS": the toggle and the primary button take the accent, the radius steps are the
 * `--astrid-radius-*` tokens, the off-token type sizes are gone, and the actions menu is the
 * horizontal ellipsis with the box-and-arrow share glyph.
 *
 * The classes are compiled through the real Tailwind config (compile-tailwind.ts), so this reads
 * the colour a class becomes, not its name.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MoreVertical, Share } from 'lucide-react'
import type { ReactElement } from 'react'
import type { Task, User } from '@/types/task'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { compileClasses, ruleFor } from './compile-tailwind'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({ t: (key: string) => key }),
}))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: () => true }),
}))

import { TaskActionMenu } from '@/components/task-detail/TaskActionMenu'

beforeAll(() => {
  const w = window as unknown as Record<string, unknown>
  w.PointerEvent ??= MouseEvent
  const proto = Element.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.setPointerCapture ??= () => {}
  proto.releasePointerCapture ??= () => {}
  proto.scrollIntoView ??= () => {}
})

/**
 * The backgrounds a class list draws under one variant (`hover:`, `data-[state=checked]:`).
 * The utility is compiled without its variant: Tailwind writes a data-state variant as an
 * attribute selector, which ruleFor does not match, and the colour is the same either way.
 */
async function backgroundOf(className: string, prefix: string): Promise<string[]> {
  const utilities = className
    .split(/\s+/)
    .filter((c) => c.startsWith(`${prefix}bg-`))
    .map((c) => c.slice(prefix.length))
  const css = await compileClasses(utilities)
  return utilities.map((c) => ruleFor(css, c)).filter(Boolean)
}

describe('ADEV-834 P1: a toggle that is on is the accent', () => {
  it('draws the checked track in --astrid-accent, not the text colour', async () => {
    render(<Switch checked aria-label="toggle" onCheckedChange={() => {}} />)
    const track = screen.getByRole('switch')
    const backgrounds = await backgroundOf(track.className, 'data-[state=checked]:')
    expect(backgrounds.join(' ')).toContain('--astrid-accent)')
    expect(backgrounds.join(' ')).not.toContain('--primary')
  })
})

describe('ADEV-834 P2: the primary button is the accent', () => {
  it('fills with --astrid-accent and labels with --astrid-accent-text', async () => {
    render(<Button>Save</Button>)
    const button = screen.getByRole('button', { name: 'Save' })
    const css = await compileClasses(button.className.split(/\s+/))
    const rules = button.className.split(/\s+/).map((c) => ruleFor(css, c)).join(' ')
    expect(rules).toContain('--astrid-accent)')
    expect(rules).toContain('--astrid-accent-text')
    expect(rules).not.toContain('--primary')
  })

  it('hovers to --astrid-accent-hover', async () => {
    render(<Button>Save</Button>)
    const button = screen.getByRole('button', { name: 'Save' })
    const backgrounds = await backgroundOf(button.className, 'hover:')
    expect(backgrounds.join(' ')).toContain('--astrid-accent-hover')
  })
})

describe('ADEV-834 P3: the radius steps are the radius tokens', () => {
  it.each([
    ['rounded-lg', '--astrid-radius-lg'],
    ['rounded-md', '--astrid-radius-md'],
    ['rounded-sm', '--astrid-radius-sm'],
  ])('%s is var(%s)', async (className, token) => {
    const css = await compileClasses([className])
    expect(ruleFor(css, className)).toBe(`border-radius: var(${token})`)
  })
})

describe('ADEV-834 P4: no type size outside the tokens', () => {
  it.each(['text-display', 'text-title', 'text-subtitle', 'text-body', 'text-caption', 'text-micro'])(
    '%s no longer compiles',
    async (className) => {
      const css = await compileClasses([className])
      expect(ruleFor(css, className)).toBe('')
    },
  )
})

describe('ADEV-834 P7 / ADEV-1249: the actions menu is the vertical ellipsis, share the box-and-arrow', () => {
  const task = {
    id: 't1',
    title: 'A task',
    completed: false,
    lists: [{ id: 'l', name: 'L', privacy: 'PRIVATE' }],
  } as unknown as Task
  const currentUser = { id: 'u1', email: 'u@example.com', name: 'U', createdAt: new Date() } as User

  /** The lucide class an icon renders with (`lucide-ellipsis`, `lucide-share`). */
  function lucideClass(icon: ReactElement): string {
    const { container, unmount } = render(icon)
    const cls = [...container.querySelector('svg')!.classList].find((c) => c.startsWith('lucide-'))!
    unmount()
    return cls
  }

  it('draws the trigger with MoreVertical and Share with Share', async () => {
    // ADEV-1249: vertical, as Jon asked (it was horizontal under ADEV-834).
    const ellipsis = lucideClass(<MoreVertical />)
    const share = lucideClass(<Share />)
    render(
      <TaskActionMenu
        task={task}
        currentUser={currentUser}
        onCopy={() => {}}
        onShare={() => {}}
        onDelete={() => {}}
        onTestReminder={() => {}}
        reminderDebugMode={false}
      />,
    )
    const trigger = screen.getByLabelText('tasks.detail.taskActions')
    expect(trigger.querySelector('svg')!.classList.contains(ellipsis)).toBe(true)
    // ADEV-1249: 24px, up from 20px, so the header control is not too small.
    expect(trigger.querySelector('svg')!.classList.contains('w-6')).toBe(true)

    const userEvent = (await import('@testing-library/user-event')).default
    await userEvent.click(trigger)
    const shareItem = screen.getByText('actions.share').closest('[role="menuitem"]')!
    expect(shareItem.querySelector('svg')!.classList.contains(share)).toBe(true)
  })
})
