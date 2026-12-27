/** ADEV-1311: is a person still waiting for this agent's answer in a task's comments? */
import { describe, expect, it } from 'vitest'
import { personAwaitsAgent } from '@/lib/agent-comment-working'
import { claimOriginComment } from '@/lib/agent-claim-origin'
import { redoClaimComment } from '@/lib/fixall-claim'

const person = (content: string) => ({ authorId: 'jo', content, author: { isAIAgent: false } })
const agent = (content: string, authorId = 'claude') => ({ authorId, content, author: { isAIAgent: true } })
const waits = (...newestFirst: Parameters<typeof personAwaitsAgent>[0]) => personAwaitsAgent(newestFirst, 'claude')

describe('personAwaitsAgent (ADEV-1311)', () => {
  it('waits from a person\'s comment until the agent\'s own', () => {
    expect(waits(person('hi'))).toBe(true)
    expect(waits(agent('done'), person('hi'))).toBe(false)
    expect(waits(person('and now?'), agent('done'), person('hi'))).toBe(true)
    expect(waits()).toBe(false)
  })

  it('does not take what a claim or a failed run writes for an answer', () => {
    expect(waits(agent(claimOriginComment({ device: 'my-mac' })!), person('hi'))).toBe(true)
    expect(waits(agent(redoClaimComment('abcdef0123456789')), person('hi'))).toBe(true)
    expect(waits(agent('Agent run failed: exit 1. Releasing the claim.'), person('hi'))).toBe(true)
  })

  it('looks past system notes and other agents', () => {
    expect(waits({ authorId: null, content: 'moved to Doing', author: null }, agent('fyi', 'codex'), person('hi'))).toBe(true)
  })

  it('leaves out a comment that names only somebody else', () => {
    expect(waits(person('@[Sam](sam) thoughts?'))).toBe(false)
    expect(waits(person('@[Sam](sam) @[Claude](claude) thoughts?'))).toBe(true)
  })
})
