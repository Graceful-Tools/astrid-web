import { describe, it, expect } from 'vitest'
import { getInitials } from '@/lib/initials'

// ADEV-1102 item 8: web read "UL", the app "UT" for one user. Core's
// User::initials (astrid-rules model/user.rs) takes the first TWO words,
// two letters of an email, and "•" for nobody.
describe('ADEV-1102: getInitials follows core User::initials', () => {
  it('takes the first two words, not the last', () => {
    expect(getInitials('User Test Account')).toBe('UT')
    expect(getInitials('Ada Lovelace')).toBe('AL')
  })

  it('takes two letters of a single word', () => {
    expect(getInitials('Ada')).toBe('AD')
  })

  it('takes two letters of an email', () => {
    expect(getInitials('ada@example.com')).toBe('AD')
  })

  it('draws one neutral glyph for nobody, not "?"', () => {
    expect(getInitials(null)).toBe('•')
    expect(getInitials('   ')).toBe('•')
  })
})
