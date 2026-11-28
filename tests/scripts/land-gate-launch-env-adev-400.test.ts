/**
 * ADEV-400: the --gate predeploy must run with the environment land-and-deploy was LAUNCHED with,
 * not the one after loadScriptEnv() copied the local env file into process.env. Inheriting that
 * file made the gate differ from CI: NODE_ENV broke `next build`, and other keys changed what the
 * unit tests saw, so the gate went red on commits CI and a plain shell passed.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'

const source = readFileSync('scripts/land-and-deploy.ts', 'utf8')

describe('the land gate runs with the launch-time environment (ADEV-400)', () => {
  it('snapshots the environment before loadScriptEnv() runs', () => {
    const snapshotAt = source.indexOf('const LAUNCH_ENV')
    const loadAt = source.search(/^loadScriptEnv\(\)/m)
    expect(snapshotAt).toBeGreaterThan(-1)
    expect(loadAt).toBeGreaterThan(-1)
    expect(snapshotAt).toBeLessThan(loadAt)
  })

  it('gives the gate that snapshot, never the loaded process environment', () => {
    expect(source).toMatch(/gateEnv\(LAUNCH_ENV\)/)
    expect(source).not.toMatch(/gateEnv\(process\.env\)/)
  })
})
