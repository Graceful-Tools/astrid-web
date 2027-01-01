// @vitest-environment node
/**
 * ADEV-1678: web closes and resumes its live connection by astrid-core's rule (ADEV-1673).
 *
 * packages/astrid-rules/fixtures/live-updates.json is generated in astrid-core and vendored. Every
 * case is put to web's copy (lib/realtime/idle-policy.ts) and to the browser build that ships
 * beside it, so a change to either one alone goes red here.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import {
  HIDDEN_CLOSE_SECS, OVERLAP_SECS, REPLAY_SECS, UNTOUCHED_CLOSE_SECS, liveConnection, liveResume, type Presence,
} from '@/lib/realtime/idle-policy'
import { EVENT_TTL_SECONDS } from '@/lib/realtime/types'

type Request =
  | ({ kind: 'liveConnection' } & Presence)
  | { kind: 'liveResume'; lastPingMs?: number; nowMs: number }

const vendored = (file: string) => path.join(process.cwd(), 'packages', 'astrid-rules', file)
const fixture = JSON.parse(readFileSync(vendored('fixtures/live-updates.json'), 'utf8')) as {
  cases: Array<{ name: string; request: Request; answer: { ok: true; value: unknown } }>
  limits: Record<string, number>
}
glue.initSync({ module: readFileSync(vendored('web/astrid_rules_wasm_bg.wasm')) })

const web = (request: Request) =>
  request.kind === 'liveConnection'
    ? liveConnection(request)
    : liveResume({ lastPingMs: request.lastPingMs ?? null, nowMs: request.nowMs })

describe('the live connection rule vs astrid-core (ADEV-1678)', () => {
  it('has all the cases, and the same limits', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(18)
    expect(fixture.limits).toEqual({
      hiddenCloseSecs: HIDDEN_CLOSE_SECS,
      untouchedCloseSecs: UNTOUCHED_CLOSE_SECS,
      replaySecs: REPLAY_SECS,
      overlapSecs: OVERLAP_SECS,
    })
  })

  it('counts on the replay the server really keeps', () => {
    expect(REPLAY_SECS).toBe(EVENT_TTL_SECONDS)
  })

  it.each(fixture.cases)('$name', ({ request, answer }) => {
    expect(web(request)).toEqual(answer.value)
    expect(JSON.parse(glue.runJson(JSON.stringify(request)))).toEqual(answer)
  })
})
