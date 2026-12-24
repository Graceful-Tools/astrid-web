/** ADEV-1192 — the picker leaves out an unconnected agent that is not on the list. */
import { describe, expect, it } from 'vitest'
import { offerableUsers } from '@/lib/assignable-users'

const agent = (id: string, isConnected: boolean, isOnList: boolean) => ({
  id, email: id + '@x', isAIAgent: true, isConnected, isOnList,
})

describe('offerableUsers (ADEV-1192)', () => {
  it('keeps an unconnected agent on the list, for its "Connect to use" row', () => {
    expect(offerableUsers([agent('a', false, true)]).map(u => u.id)).toEqual(['a'])
  })
  it('drops an unconnected agent off the list', () => {
    expect(offerableUsers([agent('b', false, false)])).toEqual([])
  })
  it('keeps a connected agent off the list', () => {
    expect(offerableUsers([agent('c', true, false)]).map(u => u.id)).toEqual(['c'])
  })
  it('keeps people', () => {
    expect(offerableUsers([{ id: 'p', email: 'p@x' }]).map(u => u.id)).toEqual(['p'])
  })
})
