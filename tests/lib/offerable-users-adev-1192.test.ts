/**
 * ADEV-1192, ADEV-1190: on a list the pickers offer only the agents added in its settings.
 * Jon's second report: Codex and Custom Agent, connected but not on the list, were offered.
 */
import { describe, expect, it } from 'vitest'
import { offerableUsers } from '@/lib/assignable-users'

const agent = (id: string, isConnected: boolean, isOnList?: boolean) => ({
  id, email: id + '@x', isAIAgent: true, isConnected, ...(isOnList === undefined ? {} : { isOnList }),
})
const offered = (...users: Parameters<typeof offerableUsers>[0]) => offerableUsers(users).map(u => u.id)

describe('offerableUsers (ADEV-1190)', () => {
  it('keeps the agents on the list, "Connect to use" ones too', () => {
    expect(offered(agent('claude', true, true), agent('muse', false, true))).toEqual(['claude', 'muse'])
  })
  it('drops every agent off the list, connected or not', () => {
    expect(offered(agent('codex', true, false), agent('gemini', false, false))).toEqual([])
  })
  it('offers a task on no list the connected agents', () => {
    expect(offered(agent('codex', true), agent('muse', false))).toEqual(['codex'])
  })
  it('keeps people', () => {
    expect(offered({ id: 'p', email: 'p@x' })).toEqual(['p'])
  })
})
