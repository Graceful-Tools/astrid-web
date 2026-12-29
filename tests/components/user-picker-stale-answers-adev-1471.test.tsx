/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1471: the people offered are always the answer to the last thing asked, for the list the
 * picker is on now.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { UserPicker } from '@/components/user-picker'

interface HeldRequest {
  params: URLSearchParams
  answer: (...users: unknown[]) => Promise<void>
}

/** Every request, held until the test answers it. */
let requests: HeldRequest[]

beforeEach(() => {
  requests = []
  global.fetch = vi.fn((url: string) =>
    new Promise(resolve => {
      requests.push({
        params: new URL(url, 'http://localhost').searchParams,
        answer: (...users) => act(async () => resolve({ ok: true, json: async () => ({ users }) })),
      })
    })
  ) as never
})

const person = (id: string, name: string) => ({ id, name, email: `${id}@example.com`, image: null })
const lastFor = (param: string, value: string) =>
  requests.filter(request => request.params.get(param) === value).at(-1) as HeldRequest
const picker = (listIds: string[]) => <UserPicker onUserSelect={vi.fn()} listIds={listIds} inline debounceMs={0} />

describe('UserPicker keeps answers with what was asked (ADEV-1471)', () => {
  it('shows the people for the last thing typed when an older search answers last', async () => {
    render(picker(['a']))
    const input = screen.getByRole('textbox')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'ann' } })
    await waitFor(() => expect(lastFor('q', 'ann')).toBeTruthy())
    fireEvent.change(input, { target: { value: 'bob' } })
    await waitFor(() => expect(lastFor('q', 'bob')).toBeTruthy())

    await lastFor('q', 'bob').answer(person('bob', 'Bob'))
    await lastFor('q', 'ann').answer(person('ann', 'Ann'))

    expect(screen.getByText('Bob')).toBeInTheDocument()
    expect(screen.queryByText('Ann')).toBeNull()
  })

  it("never offers one list's people under another", async () => {
    const { rerender } = render(picker(['a']))
    fireEvent.focus(screen.getByRole('textbox'))
    await lastFor('listIds', 'a').answer(person('ann', 'Ann from A'))
    expect(screen.getByText('Ann from A')).toBeInTheDocument()

    rerender(picker(['b']))
    expect(screen.queryByText('Ann from A')).toBeNull()
    await lastFor('listIds', 'b').answer(person('bob', 'Bob from B'))
    expect(screen.getByText('Bob from B')).toBeInTheDocument()
  })
})
