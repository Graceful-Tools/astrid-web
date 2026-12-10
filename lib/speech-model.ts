/**
 * Where clients download the on-device speech model for voice add-task (ADEV-768, the
 * web half of iOS ADEV-745). Server-only.
 *
 * Jon's decisions on ADEV-745: speech is transcribed ON THE DEVICE with WhisperKit, the
 * model is downloaded only when the person agrees to it (never shipped in the app), and
 * the SERVER names where it comes from. That last part keeps the partner promise in the
 * clients' network policy ("the app talks to its server, and to addresses the server
 * hands out"): a partner points this at its own copy or offers nothing, and with nothing
 * offered the clients show no mic.
 *
 * `ASTRID_SPEECH_MODEL`:
 *   - unset: hosted Astrid (`IS_ASTRID_IDENTITY`) offers WhisperKit's large-v3 turbo from
 *     Hugging Face; every other brand offers nothing, so a partner never sends its users to
 *     a third party by default;
 *   - `off` (or false/0/no): offer nothing;
 *   - JSON `{ endpoint, repo, variant, sizeBytes }`: offer that model.
 *
 * A malformed value offers nothing rather than throwing: a bad variable must not take
 * down /api/v1/capabilities.
 */

import { IS_ASTRID_IDENTITY } from '@/lib/brand/config'

/** One WhisperKit model: a Hugging Face–style hub, the repo on it, and the model folder. */
export interface SpeechModel {
  /** The hub's base URL. https only. */
  endpoint: string
  /** `owner/name` on that hub. */
  repo: string
  /** The model folder inside the repo. */
  variant: string
  /** The download's size, so the client can say how big it is before asking. */
  sizeBytes: number
}

export interface SpeechOffering {
  model: SpeechModel
}

/** WhisperKit's large-v3 turbo, about 632 MB. What hosted Astrid offers when nothing is set. */
export const ASTRID_DEFAULT_SPEECH_MODEL: SpeechModel = {
  endpoint: 'https://huggingface.co',
  repo: 'argmaxinc/whisperkit-coreml',
  variant: 'openai_whisper-large-v3-v20240930_turbo_632MB',
  sizeBytes: 632_000_000,
}

const OFF = ['off', 'false', '0', 'no']
const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/
const VARIANT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** A configured model, or null when any field is unusable. */
export function parseSpeechModel(raw: string): SpeechModel | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const { endpoint, repo, variant, sizeBytes } = parsed as Record<string, unknown>
  if (typeof endpoint !== 'string') return null
  let url: URL
  try {
    url = new URL(endpoint.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null
  if (typeof repo !== 'string' || !REPO.test(repo.trim()) || repo.includes('..')) return null
  if (typeof variant !== 'string' || !VARIANT.test(variant.trim()) || variant.includes('..')) return null
  if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) return null
  return {
    endpoint: url.toString().replace(/\/+$/, ''),
    repo: repo.trim(),
    variant: variant.trim(),
    sizeBytes,
  }
}

/** The server-only variable, read literally so scripts/check-env-schema.ts sees it. */
function speechEnv(): Record<string, string | undefined> {
  return { ASTRID_SPEECH_MODEL: process.env.ASTRID_SPEECH_MODEL }
}

/** What `/api/v1/capabilities` publishes as `speech`, or null to leave it out. */
export function speechOffering(
  env: Record<string, string | undefined> = speechEnv(),
  isAstridIdentity: boolean = IS_ASTRID_IDENTITY,
): SpeechOffering | null {
  const raw = env.ASTRID_SPEECH_MODEL?.trim()
  if (!raw) return isAstridIdentity ? { model: ASTRID_DEFAULT_SPEECH_MODEL } : null
  if (OFF.includes(raw.toLowerCase())) return null
  const model = parseSpeechModel(raw)
  return model ? { model } : null
}
