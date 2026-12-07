/**
 * ADEV-669 — button text in reminder emails must be white. A class rule alone
 * loses to a mail client's default link colour, so the anchors carry it inline.
 */
import { describe, it, expect, vi } from 'vitest'

const { sent } = vi.hoisted(() => ({ sent: [] as Array<{ html: string }> }))
vi.mock('@/lib/email-transport', () => ({
  isEmailTransportLive: () => true,
  sendTransportEmail: async (mail: { html: string }) => {
    sent.push(mail)
    return { id: 'm1' }
  },
}))

import { EmailReminderService } from '@/lib/email-reminder-service'

describe('reminder email button contrast (ADEV-669)', () => {
  it('every button anchor sets white text inline', async () => {
    await new EmailReminderService().sendTaskReminder({
      taskId: 't1',
      title: 'Pay rent',
      dueDateTime: new Date(Date.now() + 3600_000),
      listNames: [],
      assigneeEmail: 'u@example.com',
      assigneeName: 'Ana',
    } as never)
    const anchors = sent[0].html.match(/<a [^>]*class="button[^"]*"[^>]*>/g) ?? []
    expect(anchors.length).toBeGreaterThanOrEqual(2)
    for (const a of anchors) expect(a).toMatch(/style="[^"]*color:\s*white/)
  })
})
