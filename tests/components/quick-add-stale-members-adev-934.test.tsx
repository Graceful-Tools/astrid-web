/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-934: switching the quick-add List row from A to B while A's members are loading must end
 * with B's people in the Who row. The in-flight guard used to block B's request, and A's late
 * answer then marked the fetch done (Copilot on PR #1382).
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { PriorityAssigneePicker } from '@/components/priority-assignee-picker'

vi.mock('@/lib/i18n/client', () => ({ useTranslations: () => ({ t: (key: string) => key }) }))

const pending: Record<string, (users: unknown[]) => void> = {}
global.fetch = vi.fn((url: string) => {
  const list = new URL(url, 'http://x').searchParams.get('listIds') ?? ''
  return new Promise(resolve => {
    pending[list] = users => resolve({ ok: true, json: async () => ({ users }) })
  })
}) as never

const person = (id: string, name: string) => ({ id, name, email: `${id}@x.test`, createdAt: new Date() })

function sheet(listIds: string[]) {
  return (
    <PriorityAssigneePicker
      isOpen
      onClose={vi.fn()}
      onSelect={vi.fn()}
      selectedPriority={0}
      selectedAssignee={null}
      availableUsers={[]}
      layout="quickAdd"
      listIds={listIds}
    />
  )
}

describe('ADEV-934: the Who row follows the picked list', () => {
  it("shows B's people when A's answer arrives after the switch", async () => {
    const { rerender } = render(sheet(['a']))
    expect(pending.a).toBeTruthy()
    rerender(sheet(['b']))
    // B's request starts on its own, without waiting for A's.
    expect(pending.b).toBeTruthy()
    await act(async () => pending.b([person('bob', 'Bob from B')]))
    // A answers late, after B: it must not overwrite B's people.
    await act(async () => pending.a([person('ann', 'Ann from A')]))
    expect(screen.queryByText('Ann from A')).toBeNull()
    expect(screen.getByText('Bob from B')).toBeTruthy()
  })
})
