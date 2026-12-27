/**
 * Speech to text in the browser, on the device only (ADEV-1352, web's half of ADEV-1351).
 *
 * The apps transcribe on the device and no audio leaves it. A browser's `SpeechRecognition` may
 * send audio to the browser maker's servers unless `processLocally` is true, which makes on-device
 * recognition a requirement: with it set, a missing language pack is an error, never a fallback to
 * a server. So everything here asks for local recognition only, and a browser that cannot say it
 * has it (no `available()`, no `processLocally`) counts as having no speech at all.
 */
import { apiGet } from '@/lib/api'

export type LocalSpeechAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable'

export interface SpeechResultEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>
}

export interface LocalRecognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  processLocally: boolean
  onresult: ((event: SpeechResultEvent) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

interface LocalSpeechOptions {
  langs: string[]
  processLocally: true
}

interface LocalRecognitionConstructor {
  new (): LocalRecognition
  available(options: LocalSpeechOptions): Promise<LocalSpeechAvailability>
  install(options: LocalSpeechOptions): Promise<boolean>
}

/**
 * Whether it is safe to ask at all. Chromium builds without Google's on-device speech service still
 * expose `available()`, and asking for local recognition there crashes the whole tab (seen on
 * Chromium 161; Google Chrome 159 answers). A crash cannot be caught, so only a browser that says it
 * is Google Chrome is asked, and every other one shows no mic.
 */
function isGoogleChrome(): boolean {
  const { userAgentData } = navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string }> } }
  return userAgentData?.brands?.some(({ brand }) => brand === 'Google Chrome') ?? false
}

/** The browser's recogniser, or null when it cannot promise to stay on the device. */
function localRecognizer(): LocalRecognitionConstructor | null {
  if (typeof window === 'undefined' || !isGoogleChrome()) return null
  const scope = window as unknown as Record<string, unknown>
  const found = (scope.SpeechRecognition ?? scope.webkitSpeechRecognition) as LocalRecognitionConstructor | undefined
  if (typeof found !== 'function' || typeof found.available !== 'function' || typeof found.install !== 'function') return null
  return 'processLocally' in found.prototype ? found : null
}

/** The region a language is asked for when the browser names none: packs are per region. */
const DEFAULT_REGION: Record<string, string> = {
  en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', it: 'it-IT', ja: 'ja-JP',
  ko: 'ko-KR', nl: 'nl-NL', pt: 'pt-BR', ru: 'ru-RU', 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW',
}

/** The tags to try, best first: the person's own regional form of the app's language, then the usual one. */
export function speechLanguages(locale: string, preferred: readonly string[]): string[] {
  const own = preferred.filter(tag => tag.includes('-') && tag.split('-')[0] === locale)
  return [...new Set([...own, DEFAULT_REGION[locale] ?? locale])]
}

/**
 * No `quality` is asked for: requiring "dictation" is refused on modest hardware that still has the
 * ordinary on-device model, and the person sees the words and can fix them before sending.
 */
const options = (lang: string): LocalSpeechOptions => ({ langs: [lang], processLocally: true })

let offeringRead: Promise<boolean> | null = null
/** Whether this deployment offers speech at all: with none offered, clients show no mic (ADEV-768). */
function deploymentOffersSpeech(): Promise<boolean> {
  offeringRead ??= apiGet('/api/v1/capabilities')
    .then(response => response.json())
    .then((body: { speech?: unknown }) => Boolean(body?.speech))
    .catch(() => {
      offeringRead = null
      return false
    })
  return offeringRead
}

/** Forget the cached offering (tests). */
export function resetSpeechOffering() {
  offeringRead = null
}

/** The language dictation can use here and whether its pack is installed, or null for no mic. */
export async function findLocalSpeech(
  locale: string,
): Promise<{ lang: string; availability: Exclude<LocalSpeechAvailability, 'unavailable'> } | null> {
  const recognizer = localRecognizer()
  if (!recognizer || !(await deploymentOffersSpeech())) return null
  for (const lang of speechLanguages(locale, navigator.languages ?? [])) {
    const availability = await recognizer.available(options(lang)).catch(() => 'unavailable' as const)
    if (availability !== 'unavailable') return { lang, availability }
  }
  return null
}

/** Download the language pack. Call only after the person agrees. */
export async function installLocalSpeech(lang: string): Promise<boolean> {
  return (await localRecognizer()?.install(options(lang)).catch(() => false)) ?? false
}

/** A recogniser that may only run on the device, or null when the browser will not promise that. */
export function createLocalRecognition(lang: string): LocalRecognition | null {
  const Recognizer = localRecognizer()
  if (!Recognizer) return null
  const recognition = new Recognizer()
  recognition.processLocally = true
  if (recognition.processLocally !== true) return null
  recognition.lang = lang
  recognition.continuous = true
  recognition.interimResults = true
  return recognition
}

/** Everything heard so far in this session. */
export function transcriptOf(event: SpeechResultEvent): string {
  return Array.from(event.results, result => result[0]?.transcript ?? '').join('').trim()
}

/** Spoken words go after what is already typed. */
export function appendSpoken(typed: string, spoken: string): string {
  if (!spoken) return typed
  return typed && !/\s$/.test(typed) ? `${typed} ${spoken}` : typed + spoken
}
