/**
 * ADEV-499: after #1149 the ship run held astrid-vscode#2 with "no check has reported yet" while
 * its one check passed. `gh pr checks --json name,bucket,workflow` needs Actions read for the
 * `workflow` field on a PRIVATE repo; the sibling token has only Contents and Pull requests, so gh
 * failed with no output and the bot read zero checks. The public repos were unaffected.
 */
import { describe, it, expect } from 'vitest'
import { readPrChecks } from '@/scripts/lib/land-and-deploy'

const forbidden = () => Object.assign(new Error('GraphQL: Resource not accessible by integration (workflow)'), { stdout: '' })

describe('readPrChecks (ADEV-499)', () => {
  it('reads name, bucket and workflow when the token can see workflows', () => {
    const gh = (args: string[]) => {
      expect(args.at(-1)).toBe('name,bucket,workflow')
      return JSON.stringify([{ name: 'check', bucket: 'pass', workflow: 'CI' }])
    }
    expect(readPrChecks(gh, ['2', '--repo', 'Graceful-Tools/astrid-vscode'])).toEqual([{ name: 'check', bucket: 'pass', workflow: 'CI' }])
  })

  it('asks again without the workflow field when the token cannot read it (a private sibling repo)', () => {
    const asked: string[] = []
    const gh = (args: string[]) => {
      asked.push(args.at(-1)!)
      if (args.at(-1) === 'name,bucket,workflow') throw forbidden()
      return JSON.stringify([{ name: 'check', bucket: 'pass' }])
    }
    expect(readPrChecks(gh, ['2', '--repo', 'Graceful-Tools/astrid-vscode'])).toEqual([{ name: 'check', bucket: 'pass' }])
    expect(asked).toEqual(['name,bucket,workflow', 'name,bucket'])
  })

  it('still reads the output of a failing-checks exit (gh exits non-zero when a check failed)', () => {
    const gh = () => {
      throw Object.assign(new Error('exit 8'), { stdout: JSON.stringify([{ name: 'build', bucket: 'fail', workflow: 'CI' }]) })
    }
    expect(readPrChecks(gh, ['5'])).toEqual([{ name: 'build', bucket: 'fail', workflow: 'CI' }])
  })

  it('returns no checks when both reads fail, which the decision treats as a wait', () => {
    const gh = () => { throw forbidden() }
    expect(readPrChecks(gh, ['5'])).toEqual([])
  })
})
