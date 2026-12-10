/**
 * ADEV-768 (web half of ADEV-745): /api/v1/capabilities names where clients download the
 * on-device speech model, and leaves it out when this deployment offers none.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  ASTRID_DEFAULT_SPEECH_MODEL,
  parseSpeechModel,
  speechOffering,
} from '@/lib/speech-model'

const custom = {
  endpoint: 'https://models.example.com/',
  repo: 'acme/whisper',
  variant: 'large-v3_turbo',
  sizeBytes: 500_000_000,
}

describe('speechOffering (ADEV-768)', () => {
  it('offers the WhisperKit turbo model on hosted Astrid when nothing is set', () => {
    expect(speechOffering({}, true)).toEqual({ model: ASTRID_DEFAULT_SPEECH_MODEL })
    expect(ASTRID_DEFAULT_SPEECH_MODEL.endpoint).toBe('https://huggingface.co')
  })

  it('offers nothing on a partner brand unless the partner configures it', () => {
    expect(speechOffering({}, false)).toBeNull()
    expect(speechOffering({ ASTRID_SPEECH_MODEL: '  ' }, false)).toBeNull()
  })

  it('turns off on the documented spellings, hosted Astrid included', () => {
    for (const off of ['off', 'OFF', 'false', '0', 'no']) {
      expect(speechOffering({ ASTRID_SPEECH_MODEL: off }, true), off).toBeNull()
    }
  })

  it('offers a configured model on any brand, with the endpoint normalised', () => {
    expect(speechOffering({ ASTRID_SPEECH_MODEL: JSON.stringify(custom) }, false)).toEqual({
      model: { ...custom, endpoint: 'https://models.example.com' },
    })
  })

  it('offers nothing for a malformed value instead of throwing or falling back', () => {
    expect(speechOffering({ ASTRID_SPEECH_MODEL: '{not json' }, true)).toBeNull()
  })
})

describe('parseSpeechModel (ADEV-768)', () => {
  const bad: Array<[string, Record<string, unknown>]> = [
    ['http endpoint', { ...custom, endpoint: 'http://models.example.com' }],
    ['credentials in the endpoint', { ...custom, endpoint: 'https://u:p@models.example.com' }],
    ['query in the endpoint', { ...custom, endpoint: 'https://models.example.com/?x=1' }],
    ['repo without owner', { ...custom, repo: 'whisper' }],
    ['repo path traversal', { ...custom, repo: 'acme/..' }],
    ['variant with a slash', { ...custom, variant: 'a/b' }],
    ['variant traversal', { ...custom, variant: '..' }],
    ['zero size', { ...custom, sizeBytes: 0 }],
    ['fractional size', { ...custom, sizeBytes: 1.5 }],
    ['size as a string', { ...custom, sizeBytes: '500' }],
  ]
  for (const [name, value] of bad) {
    it(`rejects ${name}`, () => {
      expect(parseSpeechModel(JSON.stringify(value))).toBeNull()
    })
  }

  it('rejects an array', () => {
    expect(parseSpeechModel('[]')).toBeNull()
  })
})

describe('GET /api/v1/capabilities speech block (ADEV-768)', () => {
  const ORIGINAL = process.env.ASTRID_SPEECH_MODEL

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.ASTRID_SPEECH_MODEL
    else process.env.ASTRID_SPEECH_MODEL = ORIGINAL
    vi.resetModules()
  })

  it('publishes the configured model', async () => {
    process.env.ASTRID_SPEECH_MODEL = JSON.stringify(custom)
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()
    expect(body.speech).toEqual({ model: { ...custom, endpoint: 'https://models.example.com' } })
  })

  it('leaves the key out when the deployment offers none', async () => {
    process.env.ASTRID_SPEECH_MODEL = 'off'
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()
    expect(body).not.toHaveProperty('speech')
  })
})
