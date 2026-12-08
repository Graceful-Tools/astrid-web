// Tests for scripts/lib/fixall-chain.mjs: the launchd shim starts the next run at once while the
// loop keeps finding work (Jon, 2026-12-08). Mirrors astrid-ios scripts/test-fixall-chain.mjs.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { lastResult, chainMax, shouldRunAgain, runChain, CHAIN_DEFAULT_MAX, CHAIN_LIMIT } from '@/scripts/lib/fixall-chain.mjs'

test('lastResult reads the last RESULT line, ignoring the agent report above it', () => {
  const out = 'QUEUE: 1 task ready\nRESULT: OK — 1 task (ADEV-698)\nSEEN: 1\nRESULT: FAILED — run reported: x\n'
  assert.equal(lastResult(out), 'FAILED')
  assert.equal(lastResult('RESULT: SKIPPED — nothing queued for claude\n'), 'SKIPPED')
  assert.equal(lastResult('no verdict here\n  RESULT: OK indented is not one\n'), null)
})

test('chainMax defaults to 8, clamps, and treats under 1 as off', () => {
  assert.equal(chainMax({}), CHAIN_DEFAULT_MAX)
  assert.equal(chainMax({ FIXALL_MAX_CHAIN: '' }), CHAIN_DEFAULT_MAX)
  assert.equal(chainMax({ FIXALL_MAX_CHAIN: '1' }), 1)
  assert.equal(chainMax({ FIXALL_MAX_CHAIN: '0' }), 1, 'under 1 turns chaining off')
  assert.equal(chainMax({ FIXALL_MAX_CHAIN: 'lots' }), CHAIN_DEFAULT_MAX)
  assert.equal(chainMax({ FIXALL_MAX_CHAIN: '999' }), CHAIN_LIMIT)
})

test('only a run that did work starts another, under the cap and unsignalled', () => {
  assert.equal(shouldRunAgain({ result: 'OK', runs: 1, max: 6, stopped: false }), true)
  assert.equal(shouldRunAgain({ result: 'OK', runs: 6, max: 6, stopped: false }), false)
  assert.equal(shouldRunAgain({ result: 'OK', runs: 1, max: 6, stopped: true }), false)
  assert.equal(shouldRunAgain({ result: 'SKIPPED', runs: 1, max: 6, stopped: false }), false)
  assert.equal(shouldRunAgain({ result: 'FAILED', runs: 1, max: 6, stopped: false }), false)
  assert.equal(shouldRunAgain({ result: null, runs: 1, max: 6, stopped: false }), false)
})

// A fake spawn that replays one scripted run per call.
type Run = [output: string, code: number]
interface FakeChild extends EventEmitter {
  stdout: EventEmitter
  kill: () => void
}
function fakeSpawn(runs: Run[]) {
  const calls: Array<{ command: string; args: string[] }> = []
  const spawnImpl = (command: string, args: string[]) => {
    const [output, code] = runs[calls.length] ?? ['RESULT: SKIPPED — nothing queued\n', 0]
    calls.push({ command, args })
    const child = new EventEmitter() as FakeChild
    child.stdout = new EventEmitter()
    child.kill = () => {}
    setImmediate(() => {
      child.stdout.emit('data', Buffer.from(output))
      child.emit('close', code)
    })
    return child
  }
  return { spawnImpl, calls }
}
const sink = () => {
  const s = { text: '', write(c: string | Buffer) { s.text += c.toString() } }
  return s
}
const quiet = { on() {} }
const noSleep = async () => {}

test('chains while runs do work and stops at the first SKIPPED', async () => {
  const { spawnImpl, calls } = fakeSpawn([
    ['RESULT: OK — run finished\n', 0],
    ['RESULT: OK — run finished\n', 0],
    ['RESULT: SKIPPED — nothing queued for claude\n', 0],
  ])
  const out = sink()
  const code = await runChain({ command: 'zsh', args: ['loop.sh'], env: {}, spawnImpl, out, signals: quiet, sleep: noSleep })
  assert.equal(calls.length, 3)
  assert.equal(code, 0)
  assert.match(out.text, /CHAIN: run 2 of at most 8 did work/)
  assert.ok(out.text.trimEnd().endsWith('RESULT: SKIPPED — nothing queued for claude'), 'the log still ends on a RESULT line')
})

test('a failed run ends the chain with its exit code', async () => {
  const { spawnImpl, calls } = fakeSpawn([['RESULT: FAILED — watchdog\n', 1]])
  const code = await runChain({ command: 'zsh', args: [], env: {}, spawnImpl, out: sink(), signals: quiet, sleep: noSleep })
  assert.equal(calls.length, 1)
  assert.equal(code, 1)
})

test('the cap ends a chain of runs that all did work', async () => {
  const ok: Run = ['RESULT: OK — run finished\n', 0]
  const { spawnImpl, calls } = fakeSpawn([ok, ok, ok, ok])
  await runChain({ command: 'zsh', args: [], env: { FIXALL_MAX_CHAIN: '2' }, spawnImpl, out: sink(), signals: quiet, sleep: noSleep })
  assert.equal(calls.length, 2)
})

test('a signal during the pause starts no further run', async () => {
  const signals = new EventEmitter()
  const { spawnImpl, calls } = fakeSpawn([['RESULT: OK\n', 0], ['RESULT: OK\n', 0]])
  const sleep = async () => { signals.emit('SIGTERM') }
  await runChain({ command: 'zsh', args: [], env: {}, spawnImpl, out: sink(), signals, sleep })
  assert.equal(calls.length, 1)
})
