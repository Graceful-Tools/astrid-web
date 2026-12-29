/**
 * What the server promises a Messages runner (docs/specs/MESSAGES_RUNNER_LIFECYCLE.md, ADEV-1474).
 * Run against the in-memory server the runner cases use, and against the real claim code on
 * PostgreSQL, for both callers.
 */

import { describe, expect, it } from 'vitest'

/** Who is calling: a person's own computer, or the deployment's approved service. */
export type Door = 'computer' | 'service'
export type Action = 'claim' | 'heartbeat' | 'release' | 'reply'

export interface ServerUnderTest {
  /** A new message waiting for this caller; its id. */
  waiting(door: Door): Promise<string>
  /** The person's message is gone, or its words are no longer theirs. */
  withdraw(messageId: string): Promise<void>
  /** As if the claim had been made, and last renewed, this much earlier. */
  age(messageId: string, ms: number): Promise<void>
  replies(messageId: string): Promise<string[]>
  act(
    door: Door,
    messageId: string,
    body: { action: Action; by: string; claimToken?: string; content?: string },
  ): Promise<{ status: number; body: Record<string, any> }>
}

export function describeServerLifecycle(name: string, server: () => ServerUnderTest) {
  describe.each(['computer', 'service'] as const)(`the server's side of the Messages lifecycle: ${name}, %s (ADEV-1474)`, door => {
    const isService = door === 'service'

    /** A message claimed by `first`, and what that claim may still do. */
    async function claimed() {
      const messageId = await server().waiting(door)
      const claim = await server().act(door, messageId, { action: 'claim', by: 'first' })
      expect(claim.status).toBe(200)
      const claimToken = claim.body.claimToken as string
      const as = async (action: 'heartbeat' | 'release' | 'reply', content?: string) =>
        (await server().act(door, messageId, { action, by: 'first', claimToken, content })).status
      const claimAgain = async () => (await server().act(door, messageId, { action: 'claim', by: 'second' })).status
      return { messageId, claim: claim.body, as, claimAgain }
    }

    it('gives a message to exactly one of the runners that claim it together', async () => {
      const messageId = await server().waiting(door)
      const claims = await Promise.all(['a', 'b', 'c'].map(by => server().act(door, messageId, { action: 'claim', by })))
      expect(claims.map(claim => claim.status).sort()).toEqual([200, 409, 409])
    })

    it('says how often to renew, well inside the lease', async () => {
      const { claim } = await claimed()
      const lease = Date.parse(claim.leaseExpiresAt) - Date.now()
      expect(claim.renewSeconds * 1000).toBeLessThanOrEqual(lease / 2)
    })

    it('keeps a renewed claim, and offers one that was not renewed to the next runner', async () => {
      const { messageId, as, claimAgain } = await claimed()
      await server().age(messageId, 40_000)
      expect(await as('heartbeat')).toBe(200)
      await server().age(messageId, 40_000)
      expect(await claimAgain()).toBe(409)
      await server().age(messageId, 21_000)
      expect(await claimAgain()).toBe(200)
      expect([await as('heartbeat'), await as('release'), await as('reply', 'late')]).toEqual([409, 409, 409])
      expect(await server().replies(messageId)).toEqual([])
    })

    it('offers a released message again at once, and refuses the old claim', async () => {
      const { messageId, as, claimAgain } = await claimed()
      expect(await as('release')).toBe(200)
      expect([await as('heartbeat'), await as('release'), await as('reply', 'late')]).toEqual([409, 409, 409])
      expect(await claimAgain()).toBe(200)
      expect(await server().replies(messageId)).toEqual([])
    })

    it('posts the same reply once, however often it is delivered', async () => {
      const { messageId, as, claimAgain } = await claimed()
      expect((await Promise.all([as('reply', 'Two things.'), as('reply', 'Two things.')])).sort()).toEqual([200, 201])
      expect(await as('reply', 'Something else')).toBe(200)
      expect(await server().replies(messageId)).toEqual(['Two things.'])
      expect([await claimAgain(), await as('heartbeat'), await as('release')]).toEqual([409, 409, 409])
    })

    it('answers 404 to everything about a message that was withdrawn', async () => {
      const { messageId, as, claimAgain } = await claimed()
      await server().withdraw(messageId)
      expect([await claimAgain(), await as('heartbeat'), await as('release'), await as('reply', 'late')]).toEqual([404, 404, 404, 404])
    })

    // The intentional differences: one name and one expectation for each caller.

    it(isService ? 'ends a claim for good when its lease runs out' : 'lets a computer that was asleep go on, if no other took the message', async () => {
      const { messageId, as } = await claimed()
      await server().age(messageId, 61_000)
      expect(await as('heartbeat')).toBe(isService ? 409 : 200)
      await server().age(messageId, 61_000)
      expect(await as('reply', 'Late, but here.')).toBe(isService ? 409 : 201)
    })

    it(isService ? 'ends a claim after ten minutes, however often it is renewed' : 'lets a computer renew for as long as it works', async () => {
      const { messageId, as } = await claimed()
      for (let renewals = 0; renewals < 14; renewals++) {
        await server().age(messageId, 40_000)
        expect(await as('heartbeat')).toBe(200)
      }
      await server().age(messageId, 45_000)
      expect(await as('heartbeat')).toBe(isService ? 409 : 200)
    })

    it(isService ? 'gives the words and a token for the person with the claim' : 'gives a computer no token: it has its own key', async () => {
      const { claim } = await claimed()
      expect([typeof claim.accessToken, typeof claim.message?.content]).toEqual(isService ? ['string', 'string'] : ['undefined', 'undefined'])
    })

    it(isService ? 'does not show an answer to a worker that lost the claim' : "shows a computer that lost the claim the person's answer", async () => {
      const { messageId, as } = await claimed()
      await server().age(messageId, 61_000)
      const second = await server().act(door, messageId, { action: 'claim', by: 'second' })
      await server().act(door, messageId, { action: 'reply', by: 'second', claimToken: second.body.claimToken, content: 'From the second.' })
      expect(await as('reply', 'From the first.')).toBe(isService ? 409 : 200)
      expect(await server().replies(messageId)).toEqual(['From the second.'])
    })
  })
}
