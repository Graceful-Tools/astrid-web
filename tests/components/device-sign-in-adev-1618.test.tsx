/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const submit = vi.hoisted(() => vi.fn())
vi.mock('@/app/[locale]/oauth/device/actions', () => ({ submitDeviceSignIn: submit }))
const api = vi.hoisted(() => ({ until: null as string | null, call: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiGet: async () => new Response(JSON.stringify({ enabledUntil: api.until })),
  apiCall: api.call,
}))

import { DeviceSignInSwitch } from '@/components/Settings/DeviceSignInSwitch'
import { OAuthDeviceSignIn } from '@/components/oauth-device-sign-in'

const REVIEW = {
  view: 'review',
  userCode: 'BCDF-GHJK',
  details: {
    client: { name: 'GitHub Copilot', description: null, owner: null },
    scopes: ['tasks:read'],
    account: 'me@example.test',
  },
  agent: null,
}

describe('ADEV-1618: the code page', () => {
  beforeEach(() => submit.mockReset())

  it('names the app and warns before anything is approved, then sends the answer', async () => {
    submit.mockResolvedValueOnce(REVIEW).mockResolvedValueOnce({ view: 'approved', clientName: 'GitHub Copilot' })
    render(<OAuthDeviceSignIn initialState={{ view: 'enter' }} />)
    const warning = /only if you started this yourself/i
    expect(screen.getByText(warning)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'bcdf-ghjk' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByText('GitHub Copilot')).toBeInTheDocument()
    expect(screen.getAllByText('tasks:read').length).toBeGreaterThan(0)
    expect(screen.getByText(warning)).toBeInTheDocument()
    expect(submit.mock.calls[0][1].get('user_code')).toBe('bcdf-ghjk')

    fireEvent.click(screen.getByRole('button', { name: 'Approve Access' }))
    expect(await screen.findByText('Approved')).toBeInTheDocument()
    const sent = submit.mock.calls[1][1] as FormData
    expect([sent.get('user_code'), sent.get('decision')]).toEqual(['BCDF-GHJK', 'approve'])
  })

  it('says why a code was not accepted', async () => {
    submit.mockResolvedValue({ view: 'enter', error: 'invalidCode' })
    render(<OAuthDeviceSignIn initialState={{ view: 'enter' }} />)
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/not valid or has expired/)
  })

  it('while off, offers the switch and no way to enter a code', () => {
    render(<OAuthDeviceSignIn initialState={{ view: 'off' }} />)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('link')).toHaveAttribute('href', '/settings/agents-connections#short-code-sign-in')
  })
})

describe('ADEV-1618: the switch on Agents & Connections', () => {
  beforeEach(() => {
    api.until = null
    api.call.mockReset()
  })

  it('starts off, and says until when once turned on', async () => {
    const enabledUntil = new Date(Date.now() + 3_600_000).toISOString()
    api.call.mockResolvedValue(new Response(JSON.stringify({ enabledUntil })))
    render(<DeviceSignInSwitch />)
    const control = screen.getByRole('switch', { name: 'Sign in with a short code' })
    await waitFor(() => expect(control).toBeEnabled())
    expect(control).not.toBeChecked()

    fireEvent.click(control)
    await waitFor(() => expect(control).toBeChecked())
    expect(screen.getByText(/^On until /)).toBeInTheDocument()
    expect(api.call).toHaveBeenCalledWith('/api/v1/users/me/device-sign-in', {
      method: 'PUT',
      body: JSON.stringify({ enabled: true }),
    })
  })

  it('stays off when the change fails', async () => {
    api.call.mockRejectedValue(new Error('offline'))
    render(<DeviceSignInSwitch />)
    const control = screen.getByRole('switch')
    await waitFor(() => expect(control).toBeEnabled())
    fireEvent.click(control)
    await waitFor(() => expect(control).toBeEnabled())
    expect(control).not.toBeChecked()
  })
})
