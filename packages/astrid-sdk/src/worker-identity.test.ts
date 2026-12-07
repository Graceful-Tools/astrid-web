import { describe, expect, it } from 'vitest'
import { cleanWorkerLabel, deriveWorkerIdentity, workerIdentityFields } from './worker-identity.js'

describe('ADEV-676: which device and session a claim comes from', () => {
  const host = (name: string, ppid = 4242) => ({ hostname: () => name, ppid })

  it('names a cloud run: device cloud, session run + slot, linked to the run page', () => {
    expect(deriveWorkerIdentity({
      GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '47754312566', ASTRID_AGENT_SLOT: '2',
      GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'Graceful-Tools/astrid-web',
    }, host('runner-xyz'))).toEqual({
      device: 'cloud',
      session: 'run 47754312566 · slot 2',
      sessionUrl: 'https://github.com/Graceful-Tools/astrid-web/actions/runs/47754312566',
    })
  })

  it('names a local session: the host name and the parent process', () => {
    expect(deriveWorkerIdentity({}, host('Jons-MacBook-Air.local', 811))).toEqual({
      device: 'Jons-MacBook-Air', session: 'pid 811', sessionUrl: null,
    })
    expect(deriveWorkerIdentity({}, host('build01.example.com')).device).toBe('build01')
  })

  it('prefers the names a machine or session gives itself', () => {
    expect(deriveWorkerIdentity({ ASTRID_DEVICE_LABEL: 'second Mac', ASTRID_SESSION_LABEL: 'iOS fixall' }, host('x'))).toMatchObject({
      device: 'second Mac', session: 'iOS fixall',
    })
  })

  it('leaves out what it cannot tell', () => {
    const identity = deriveWorkerIdentity({}, { hostname: () => { throw new Error('no host') }, ppid: 0 })
    expect(identity).toEqual({ device: null, session: null, sessionUrl: null })
    expect(workerIdentityFields(identity)).toEqual({})
  })

  it('cleans what it sends', () => {
    expect(cleanWorkerLabel(' a\tb ')).toBe('a b')
    expect(cleanWorkerLabel('<>')).toBeNull()
  })
})
