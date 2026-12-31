/** ADEV-1581: the project invitation says what joining gives, and a name cannot write markup into it. */
import { describe, expect, it } from 'vitest'
import { renderProjectInvitationEmailHtml } from '@/lib/email'

const invitation = {
  to: 'cathy@example.test',
  inviterName: 'Jon',
  projectName: 'Launch',
  role: 'member' as const,
  invitationUrl: 'https://example.test/invite/abc',
}

describe('the project invitation email (ADEV-1581)', () => {
  it('names the project and says it includes every list, later ones too', () => {
    const html = renderProjectInvitationEmailHtml(invitation)
    expect(html).toContain('Launch')
    expect(html).toContain('every list in the project, including lists added later')
    expect(html).toContain('href="https://example.test/invite/abc"')
    expect(html).not.toContain('manage its people')
  })

  it('tells an admin they will manage people', () => {
    expect(renderProjectInvitationEmailHtml({ ...invitation, role: 'admin' })).toContain('manage its people')
  })

  it('escapes the names people chose', () => {
    const html = renderProjectInvitationEmailHtml({ ...invitation, inviterName: '<b>x</b>', projectName: '<img src=x>' })
    expect(html).not.toContain('<b>x</b>')
    expect(html).not.toContain('<img src=x>')
  })
})
