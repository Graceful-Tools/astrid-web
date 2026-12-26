/**
 * ADEV-1272: every cloud run of Claude Code names its model.
 *
 * `claude -p` with no `--model` takes the account's default, so cloud agents worked on Sonnet 5.5
 * while the Macs used Opus. The CLI version matters too: 2.1.306 did not know Opus 5.6 and
 * resolved `opus` to 5.5. So the model is named in full, and the pinned CLI is one that knows it.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'

const MODEL = 'claude-opus-5-6'
/** The oldest CLI checked to know MODEL. Raise both together. */
const KNOWS_MODEL = [2, 1, 358]

const dir = join(process.cwd(), '.github/workflows')
const code = (text: string) => text.split('\n').filter(line => !/^\s*#/.test(line)).join('\n')
const workflows = readdirSync(dir)
  .filter(name => /\.ya?ml$/.test(name))
  .map(name => ({ name, text: code(readFileSync(join(dir, name), 'utf8')) }))

const calls = workflows.flatMap(({ name, text }) =>
  [...text.matchAll(/\bclaude -p\b[^\n]*/g)].map(match => ({ name, call: match[0] })))
const pins = workflows.flatMap(({ name, text }) =>
  [...text.matchAll(/@anthropic-ai\/claude-code(?:@(\S+))?/g)].map(match => ({ name, version: match[1] ?? '' })))

describe('cloud runs of Claude Code (ADEV-1272)', () => {
  it('finds the calls and the pins, so the checks below are not vacuous', () => {
    expect(calls.length).toBeGreaterThanOrEqual(4)
    expect(pins.length).toBeGreaterThanOrEqual(3)
  })

  it('ADEV-1272: every call names the model in full', () => {
    expect(calls.filter(({ call }) => !call.startsWith(`claude -p --model ${MODEL} `))).toEqual([])
  })

  it('ADEV-1272: every pinned CLI is one version, and it knows the model', () => {
    expect(new Set(pins.map(pin => pin.version)).size).toBe(1)
    const version = pins[0].version.split('.').map(Number)
    const older = version.findIndex((part, i) => part !== KNOWS_MODEL[i])
    expect(older === -1 || version[older] > KNOWS_MODEL[older], `pinned ${pins[0].version}`).toBe(true)
  })
})
