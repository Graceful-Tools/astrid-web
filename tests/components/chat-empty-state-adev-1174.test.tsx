// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ChatMessageList } from '@/components/chat/ChatMessageList'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({ t: (key: string) => key }),
}))

describe('ADEV-1174: an empty message panel shows the Astrid empty state', () => {
  it('draws Astrid with the message and a hint, as the Mac app does', () => {
    render(<ChatMessageList messages={[]} currentUserId="u1" isLoading={false} hasMore={false} onLoadMore={vi.fn()} />)
    expect(screen.getByTestId('empty-state-character')).toBeTruthy()
    expect(screen.getByText('chat.empty')).toBeTruthy()
    expect(screen.getByTestId('empty-state-hint').textContent).toBe('chat.emptyHint')
  })
})
