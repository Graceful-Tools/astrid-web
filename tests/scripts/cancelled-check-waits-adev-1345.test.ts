/**
 * ADEV-1345: core#347 was sent back to Ready 16 seconds before its macOS job was re-run and passed.
 * ADEV-741 excused only a cancelled check with no start time, and GitHub reports a real one. The
 * values below are what `gh pr checks` returned for core#313, whose macOS job ended `cancel` 15m01s
 * after it "started", with one commit on the PR and no job timeout.
 */
import { describe, expect, it } from 'vitest'
import { landablePullRequests, markAwaitingRerun, waitingOnChecks, type PrCheck } from '@/scripts/lib/land-and-deploy'
import { coreReworkReason } from '@/scripts/lib/pr-rework'
import { dependabotVerdict } from '@/scripts/lib/dependabot-landing'

const MACOS = { name: 'core (macos)', bucket: 'cancel', startedAt: '2026-12-24T09:13:43Z', completedAt: '2026-12-24T09:28:44Z' }
const LINUX = { name: 'core (linux)', bucket: 'pass', startedAt: '2026-12-24T09:13:43Z', completedAt: '2026-12-24T09:17:00Z' }
const HEAD = 'c0ffee12'.padEnd(40, '0')
const live = { valid: true, current: true }
const at = (iso: string) => Date.parse(iso)
const SOON = at('2026-12-24T09:28:54Z')
const LATE = at('2026-12-24T09:58:45Z')

const plain = (rows: Array<{ name: string; bucket: string }>): PrCheck[] => rows.map(({ name, bucket }) => ({ name, bucket }))
/** gh exits non-zero when a check is not green, with the JSON still on stdout. */
const ghWith = (rows: unknown) => () => { throw Object.assign(new Error('exit 1'), { stdout: JSON.stringify(rows) }) }
const mark = (rows: Array<{ name: string; bucket: string; completedAt: string }>, now: number) =>
  markAwaitingRerun(ghWith(rows), ['313'], plain(rows), now)
const pr = (checks: PrCheck[], mergeStateStatus = 'BLOCKED') => ({
  number: 313, title: 'core work', headRefName: 'agent/claude-code/ADEV-1331-x', baseRefName: 'main', headRefOid: HEAD, isDraft: false,
  mergeable: 'MERGEABLE', mergeStateStatus, cloudHandoffValid: true, files: [{ path: 'src/lib.rs' }], checks,
})

describe('ADEV-1345: a check cancelled moments ago waits for its re-run', () => {
  it('does not send the task back, although GitHub gave the job a real start time', () => {
    expect(coreReworkReason(pr(mark([LINUX, MACOS], SOON)), live)).toBeNull()
  })

  it('sends it back when nothing re-ran the job within half an hour', () => {
    expect(coreReworkReason(pr(mark([LINUX, MACOS], LATE)), live)).toBe('its checks finished red (core (macos))')
  })

  it('never excuses a failed check, alone or beside a cancelled one', () => {
    const failed = { ...LINUX, bucket: 'fail' }
    expect(coreReworkReason(pr(mark([{ ...MACOS, bucket: 'fail' }], SOON)), live)).toBe('its checks finished red (core (macos))')
    expect(coreReworkReason(pr(mark([failed, MACOS], SOON)), live)).toBe('its checks finished red (core (linux))')
  })

  it('treats a cancelled check whose end time cannot be read as red', () => {
    const checks = plain([MACOS])
    expect(markAwaitingRerun(() => { throw new Error('HTTP 403') }, ['313'], checks, SOON)).toEqual(checks)
    expect(mark([{ ...MACOS, completedAt: '0001-01-01T00:00:00Z' }], SOON)[0].awaitingRerun).toBeUndefined()
  })

  it('asks GitHub nothing more when no check was cancelled', () => {
    const checks = plain([LINUX])
    expect(markAwaitingRerun(() => { throw new Error('should not be called') }, ['313'], checks, SOON)).toBe(checks)
  })

  it.each(['BLOCKED', 'UNSTABLE', 'CLEAN'])('keeps the ship run watching but never lands it (%s)', state => {
    const waiting = pr(mark([LINUX, MACOS], SOON), state)
    const decision = landablePullRequests([waiting], { requireRunnerMarker: false })
    expect(decision.land).toEqual([])
    expect(waitingOnChecks([waiting], decision.skipped)).toEqual([313])

    const red = pr(mark([LINUX, MACOS], LATE), state)
    expect(waitingOnChecks([red], landablePullRequests([red], { requireRunnerMarker: false }).skipped)).toEqual([])
  })

  it('files no Dependabot fix task for it until the wait is over', () => {
    const dependabot = (now: number) => dependabotVerdict({
      ...pr(mark([LINUX, MACOS], now)), headRefName: 'dependabot/cargo/serde-1.0.2', baseRefName: 'main',
      author: { login: 'app/dependabot' }, title: 'Bump serde from 1.0.1 to 1.0.2',
    })
    expect(dependabot(SOON).action).toBe('wait')
    expect(dependabot(LATE).action).toBe('fix')
  })
})
