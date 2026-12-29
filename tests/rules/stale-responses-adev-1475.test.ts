/**
 * ADEV-1475: a late answer is dropped in `hooks/useAsyncData.ts` and nowhere else.
 *
 * Each shape the rule knows gets a violating fixture, and the ordinary code that
 * looks like it gets a passing one. The real tree is held by
 * tests/rules/pattern-homes-check.test.ts.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import type { PatternHomesRegister } from '@/scripts/lib/pattern-homes'
import { checkStaleResponses, staleResponseGuards, type StaleResponseRegister } from '@/scripts/lib/stale-responses'

const REACT = "import { useEffect, useRef, useState } from 'react'\n"
const guards = (body: string, path = 'hooks/use-x.ts') =>
  staleResponseGuards({ path, source: `${REACT}export function useX(id: string) {\n${body}\n}` }).map(guard => guard.kind)

const FLAG = `useEffect(() => {
  let cancelled = false
  load(id).then(next => { if (!cancelled) setData(next) })
  return () => { cancelled = true }
}, [id])`

describe('stale-response guards written by hand (ADEV-1475)', () => {
  it('finds a flag the cleanup flips, whatever it is called', () => {
    expect(guards(FLAG)).toEqual(['flag'])
    expect(guards(FLAG.replaceAll('cancelled', 'wanted'))).toEqual(['flag'])
  })

  it('finds the flag when the cleanup is a named function, or the read is awaited', () => {
    expect(
      guards(`useEffect(() => {
        let active = true
        const stop = () => { active = false }
        if (cache.has(id)) return stop
        void (async () => { const next = await load(id); if (active) setData(next) })()
        return stop
      }, [id])`),
    ).toEqual(['flag'])
  })

  it('finds a mounted ref', () => {
    expect(
      guards(`const mounted = useRef(true)
      useEffect(() => () => { mounted.current = false }, [])
      const read = async () => { const next = await load(id); if (mounted.current) setData(next) }`),
    ).toEqual(['mounted-ref'])
  })

  it('finds a request counter and a latest-key ref', () => {
    expect(
      guards(`const latest = useRef(0)
      const read = async () => {
        const mine = ++latest.current
        const next = await load(id)
        if (mine !== latest.current) return
        setData(next)
      }`),
    ).toEqual(['latest-ref'])
    expect(guards('const key = useRef(id)\nconst read = () => load(id).then(next => { if (key.current === id) setData(next) })')).toEqual(['latest-ref'])
  })

  it('finds a request aborted by the cleanup, or by the next request', () => {
    expect(
      guards(`useEffect(() => {
        const controller = new AbortController()
        load(id, controller.signal).then(setData)
        return () => controller.abort()
      }, [id])`),
    ).toEqual(['abort'])
    expect(
      guards(`const request = useRef<AbortController | null>(null)
      const read = () => {
        request.current?.abort()
        request.current = new AbortController()
        return load(id, request.current.signal).then(setData)
      }`),
    ).toEqual(['abort'])
  })

  it('leaves unrelated code alone', () => {
    // A flag with no answer to wait for.
    expect(guards('useEffect(() => { let on = true; const t = setInterval(() => { if (on) tick() }, 9); return () => { on = false; clearInterval(t) } }, [])')).toEqual([])
    // An async function's own local.
    expect(guards('const save = async () => { let saved = false; try { await put(id); saved = true } finally { if (!saved) undo() } }')).toEqual([])
    // A ref compared in a plain handler, beside an unrelated request.
    expect(guards('const last = useRef(id)\nload(id).then(setData)\nconst onDrop = () => { if (last.current !== id) return; drop() }')).toEqual([])
    // A busy ref compared before the request.
    expect(guards('const last = useRef(id)\nconst read = async () => { if (last.current === id) return; await load(id) }')).toEqual([])
    // A timeout, and a Cancel button.
    expect(guards('const send = async () => { const c = new AbortController(); setTimeout(() => c.abort(), 9); await load(id, c.signal) }')).toEqual([])
    // Prose, and a file that is not React.
    expect(guards('// let cancelled = false; return () => { cancelled = true }')).toEqual([])
    expect(staleResponseGuards({ path: 'lib/x.ts', source: FLAG })).toEqual([])
  })
})

describe('the stale-response register (ADEV-1475)', () => {
  const file = { path: 'hooks/use-x.ts', source: `${REACT}${FLAG}` }
  const register = (allowed: StaleResponseRegister['allowed']): StaleResponseRegister => ({
    description: 'x',
    home: 'hooks/useAsyncData.ts',
    allowed,
  })
  const listed = { path: file.path, count: 1, reason: 'older than the hook' }

  it('fails a new guard and names the line and the hook to use', () => {
    const [problem, ...rest] = checkStaleResponses(register([]), [file])
    expect(rest).toEqual([])
    expect(problem).toContain('hooks/use-x.ts:3')
    expect(problem).toContain('useAsyncData')
  })

  it('passes the hook itself, and a listed exception', () => {
    expect(checkStaleResponses(register([]), [{ ...file, path: 'hooks/useAsyncData.ts' }])).toEqual([])
    expect(checkStaleResponses(register([listed]), [file])).toEqual([])
  })

  it('fails a second guard in a listed file', () => {
    const twice = { ...file, source: `${file.source}\n${FLAG}` }
    expect(checkStaleResponses(register([listed]), [twice]).join('\n')).toContain('2 ')
  })

  it('fails an exception that could be lowered, is gone, is listed twice, or gives no reason', () => {
    expect(checkStaleResponses(register([{ ...listed, count: 2 }]), [file]).join('\n')).toContain('Lower its "count" to 1')
    expect(checkStaleResponses(register([listed]), []).join('\n')).toContain('Remove it')
    expect(checkStaleResponses(register([listed, listed]), [file]).join('\n')).toContain('listed twice')
    expect(checkStaleResponses(register([{ ...listed, reason: ' ' }]), [file]).join('\n')).toContain('reason')
  })

  it('is switched on in the real register', () => {
    const real = JSON.parse(readFileSync('tests/rules/pattern-homes.json', 'utf8')) as PatternHomesRegister
    expect(real.staleResponses.home).toBe('hooks/useAsyncData.ts')
  })
})
