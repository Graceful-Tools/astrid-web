import { describe, expect, it } from 'vitest'
import { annotationArgs, describeStoppedJobs, pickRedRun, runJobsArgs, type CiJob } from '../../scripts/lib/ci-logs'

/** The job that ran over on PR #1802 (run 53189580640), cut down to what ci:logs reads. */
const TIMED_OUT: CiJob = {
  databaseId: 164711590510,
  name: 'authenticated-critical',
  conclusion: 'cancelled',
  startedAt: '2027-01-01T19:42:08Z',
  completedAt: '2027-01-01T20:12:25Z',
  steps: [
    { name: 'Build application', conclusion: 'success' },
    { name: 'Run authenticated critical paths', conclusion: 'cancelled' },
    { name: 'Stop containers', conclusion: 'success' },
  ],
}
const PASSED: CiJob = { ...TIMED_OUT, databaseId: 1, name: 'test (webkit)', conclusion: 'success', steps: [] }

const run = (databaseId: number, workflowName: string, conclusion: string | null) => ({ databaseId, workflowName, conclusion })

describe('ADEV-1712: ci:logs names a job its time limit cancelled', () => {
  it('names the job, its step, how long it ran and the reason GitHub gives', () => {
    const lines = describeStoppedJobs([PASSED, TIMED_OUT], () => [
      'The job has exceeded the maximum execution time of 30m0s',
      'The operation was canceled.',
    ])
    expect(lines).toEqual([
      'CI: authenticated-critical was cancelled after 30m17s, during "Run authenticated critical paths": The job has exceeded the maximum execution time of 30m0s',
    ])
  })

  it('still names the job when the reason cannot be read', () => {
    const [line] = describeStoppedJobs([TIMED_OUT], () => {
      throw new Error('HTTP 403')
    })
    expect(line).toContain('authenticated-critical was cancelled after 30m17s')
    expect(line).toContain('GitHub gave no readable reason')
  })

  it('names a job that was cancelled before it started', () => {
    const queued: CiJob = { ...TIMED_OUT, startedAt: null, completedAt: null, steps: [] }
    expect(describeStoppedJobs([queued], () => [])[0]).toContain('authenticated-critical was cancelled: ')
  })

  it('says nothing about jobs that finished', () => {
    expect(describeStoppedJobs([PASSED, { ...PASSED, conclusion: 'failure' }], () => [])).toEqual([])
  })

  it('picks a cancelled run as red, unless a newer run of its workflow replaced it', () => {
    const cancelled = run(2, 'E2E Tests', 'cancelled')
    expect(pickRedRun([run(3, 'Predeploy', 'success'), cancelled])).toBe(cancelled)
    expect(pickRedRun([run(3, 'E2E Tests', 'success'), cancelled])).toBeUndefined()
    expect(pickRedRun([run(3, 'E2E Tests', null), cancelled])).toBeUndefined()
    const failed = run(1, 'E2E Tests', 'failure')
    expect(pickRedRun([run(3, 'E2E Tests', null), cancelled, failed])).toBe(failed)
  })

  it('only reads: a run view and a GET', () => {
    expect(runJobsArgs('9', 'o/n')).toEqual(['run', 'view', '9', '--json', 'jobs', '--repo', 'o/n'])
    expect(annotationArgs(7, 'o/n')).toEqual(['api', 'repos/o/n/check-runs/7/annotations'])
    expect(annotationArgs(7)).toEqual(['api', 'repos/{owner}/{repo}/check-runs/7/annotations'])
  })
})
