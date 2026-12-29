/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1493: "Complete this task?" loads after the page, to keep the first load within its ceiling.
 * Nothing is mocked here but the words: the question must still arrive, and until it is accepted
 * the task must not be completed.
 */
import React from 'react'
import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

vi.mock('@/lib/i18n/client', () => ({ useTranslations: () => ({ t: (key: string) => key }) }))

import { useCompletionConfirmation } from '@/components/completion-confirmation'

function Probe({ complete }: { complete: () => void }) {
  const { request, dialog } = useCompletionConfirmation('me')
  return <><button onClick={() => request({ assigneeId: 'them' }, complete)}>go</button>{dialog}</>
}

it('the question arrives, and only accepting it completes the task', async () => {
  const complete = vi.fn()
  render(<Probe complete={complete} />)
  fireEvent.click(screen.getByText('go'))
  expect(await screen.findByText('tasks.confirmCompleteTitle')).toBeTruthy()
  expect(complete).not.toHaveBeenCalled()

  fireEvent.click(screen.getByText('common.complete'))
  expect(complete).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('tasks.confirmCompleteTitle')).toBeNull()
})
