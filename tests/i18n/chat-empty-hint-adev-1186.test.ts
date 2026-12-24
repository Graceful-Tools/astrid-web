import en from '@/lib/i18n/locales/en.json'

// ADEV-1186: web's empty chat hint must match iOS `chat.empty.hint`.
describe('chat empty hint parity (ADEV-1186)', () => {
  it('uses the iOS wording', () => {
    expect(en.chat.empty).toBe('No messages yet')
    expect(en.chat.emptyHint).toBe('Start a conversation or @mention an AI agent')
  })
})
