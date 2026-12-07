import { describe, expect, it } from 'vitest'
import { claimOriginComment, parseClaimLabel, parseClaimOrigin, parseSessionUrl, WORKER_LABEL_MAX } from '@/lib/agent-claim-origin'

const RUN = 'https://github.com/Graceful-Tools/astrid-web/actions/runs/47754312566'

describe('agent claim origin (ADEV-676)', () => {
  it('keeps readable labels and drops the rest', () => {
    expect(parseClaimLabel('  run 4775 ·\tslot 2 ')).toBe('run 4775 · slot 2')
    expect(parseClaimLabel('<b>mac</b>')).toBe('bmac/b')
    expect(parseClaimLabel('x'.repeat(100))).toHaveLength(WORKER_LABEL_MAX)
    expect(parseClaimLabel('!!!')).toBeNull()
    expect(parseClaimLabel(42)).toBeNull()
  })

  it('keeps only GitHub Actions run links', () => {
    expect(parseSessionUrl(RUN)).toBe(RUN)
    expect(parseSessionUrl(`${RUN}/attempts/2`)).toBe(`${RUN}/attempts/2`)
    expect(parseSessionUrl('https://evil.example/actions/runs/1')).toBeNull()
    expect(parseSessionUrl(`${RUN}?x=1`)).toBeNull()
  })

  it('leaves out absent and bad fields', () => {
    expect(parseClaimOrigin({ device: 'cloud', session: 7, sessionUrl: 'nope' })).toEqual({ device: 'cloud' })
  })

  it('says where the claim came from, or nothing', () => {
    expect(claimOriginComment({ device: 'cloud', session: 'run 47754312566 · slot 2', sessionUrl: RUN }))
      .toBe(`Picked up on cloud · run 47754312566 · slot 2 (${RUN}).`)
    expect(claimOriginComment({ device: 'second-mac', session: 'pid 811' })).toBe('Picked up on second-mac · pid 811.')
    expect(claimOriginComment({ sessionUrl: RUN })).toBeNull()
    expect(claimOriginComment({})).toBeNull()
  })
})
