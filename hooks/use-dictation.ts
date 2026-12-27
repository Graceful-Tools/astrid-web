import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  appendSpoken,
  createLocalRecognition,
  findLocalSpeech,
  installLocalSpeech,
  transcriptOf,
  type LocalRecognition,
} from '@/lib/on-device-speech'

/** `unavailable` draws no mic; `preparing` is the language pack downloading. */
export type DictationStatus = 'unavailable' | 'ready' | 'preparing' | 'listening'
export type DictationFailure = 'microphoneBlocked' | 'failed' | 'downloadFailed'

interface DictationOptions {
  /** Off draws no mic and asks the browser nothing. */
  enabled: boolean
  locale: string
  value: string
  onChange: (value: string) => void
  /** What the text belongs to: moving to another one ends the dictation. */
  scope?: string
  onFailure: (failure: DictationFailure) => void
}

/**
 * Dictation into a controlled text field, on the device only (ADEV-1352).
 *
 * The words heard are written after the text that was there when listening began. The field's owner
 * calls `end()` when the person types or sends, and a value this hook did not write (a sent comment
 * clearing the field) ends it too, so late words never refill a sent comment.
 */
export function useDictation({ enabled, locale, value, onChange, scope, onFailure }: DictationOptions) {
  const [status, setStatus] = useState<DictationStatus>('unavailable')
  const [askingToDownload, setAskingToDownload] = useState(false)
  const speech = useRef<Awaited<ReturnType<typeof findLocalSpeech>>>(null)
  const session = useRef<{ recognition: LocalRecognition; expected: Set<string> } | null>(null)
  const latest = useRef({ value, onChange, onFailure })
  useLayoutEffect(() => { latest.current = { value, onChange, onFailure } })

  /** Stop at once and drop anything still being recognised. */
  const end = useCallback(() => {
    const current = session.current
    if (!current) return
    session.current = null
    current.recognition.onresult = null
    current.recognition.onerror = null
    current.recognition.onend = null
    current.recognition.abort()
    setStatus('ready')
  }, [])

  useEffect(() => {
    if (!enabled) return
    let current = true
    void findLocalSpeech(locale).then(found => {
      if (!current) return
      speech.current = found
      setStatus(found ? 'ready' : 'unavailable')
    })
    return () => {
      current = false
      end()
      setStatus('unavailable')
    }
  }, [enabled, locale, end])

  // Another task's field, or the field going away.
  useEffect(() => end, [scope, end])

  useLayoutEffect(() => {
    if (session.current && !session.current.expected.has(value)) end()
  }, [value, end])

  const listen = useCallback(() => {
    const recognition = speech.current && createLocalRecognition(speech.current.lang)
    if (!recognition) return
    const typed = latest.current.value
    const expected = new Set([typed])
    recognition.onresult = event => {
      if (session.current?.recognition !== recognition) return
      const next = appendSpoken(typed, transcriptOf(event))
      // Once words are in, going back to the text before them can only be someone else's write.
      if (next !== typed) expected.delete(typed)
      expected.add(next)
      latest.current.onChange(next)
    }
    recognition.onerror = event => {
      if (event.error === 'no-speech' || event.error === 'aborted') return
      latest.current.onFailure(event.error === 'not-allowed' ? 'microphoneBlocked' : 'failed')
    }
    recognition.onend = () => {
      if (session.current?.recognition !== recognition) return
      session.current = null
      setStatus('ready')
    }
    session.current = { recognition, expected }
    try {
      recognition.start()
      setStatus('listening')
    } catch {
      end()
      latest.current.onFailure('failed')
    }
  }, [end])

  /** The mic: start, or stop and keep the last words still being recognised. */
  const toggle = useCallback(() => {
    if (session.current) session.current.recognition.stop()
    else if (speech.current?.availability === 'available') listen()
    else setAskingToDownload(true)
  }, [listen])

  /** The person agreed to the download. It ends ready, not listening: the mic never opens by itself. */
  const download = useCallback(async () => {
    setAskingToDownload(false)
    const wanted = speech.current
    if (!wanted) return
    setStatus('preparing')
    const installed = await installLocalSpeech(wanted.lang)
    if (speech.current !== wanted) return
    if (installed) speech.current = { ...wanted, availability: 'available' }
    else latest.current.onFailure('downloadFailed')
    setStatus('ready')
  }, [])

  const cancelDownload = useCallback(() => setAskingToDownload(false), [])

  return { status, toggle, end, askingToDownload, download, cancelDownload }
}
