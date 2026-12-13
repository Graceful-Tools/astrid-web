/**
 * ADEV-895: add a list inside a project uses the same modal as All Lists, with
 * "Shared with" pre-filled to the project's members.
 */
import React from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AddListModal } from '@/components/add-list-modal'

vi.mock('@/components/github/GitHubProjectPickerDialog', () => ({ GitHubProjectPickerDialog: () => null }))

const user = { id: 'u1' } as never

describe('AddListModal initial members (ADEV-895)', () => {
  it('starts empty without a project', () => {
    render(<AddListModal onClose={vi.fn()} onCreateList={vi.fn()} currentUser={user} />)
    expect(screen.queryByText('a@example.com')).toBeNull()
  })

  it('pre-fills Shared with from the project members', () => {
    render(
      <AddListModal
        onClose={vi.fn()}
        onCreateList={vi.fn()}
        currentUser={user}
        initialMemberEmails={['a@example.com', 'b@example.com']}
      />,
    )
    expect(screen.getByText('a@example.com')).toBeInTheDocument()
    expect(screen.getByText('b@example.com')).toBeInTheDocument()
  })
})
