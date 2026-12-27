/**
 * ADEV-1352: a microphone inside the add-a-comment field. Speech is recognised on the device only,
 * words go after the typed text, and sending or editing ends it so late words cannot come back.
 */
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RichTextInput } from '@/components/shared/RichTextInput'
import { resetSpeechOffering, speechLanguages } from '@/lib/on-device-speech'

const mocks = vi.hoisted(() => ({ apiGet: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api', async importOriginal => ({ ...(await importOriginal<object>()), apiGet: mocks.apiGet }))
vi.mock('@/hooks/use-toast', () => ({ toast: mocks.toast }))

class FakeRecognition {
  static sessions: FakeRecognition[] = []
  static available = vi.fn()
  static install = vi.fn()
  lang = ''
  continuous = false
  interimResults = false
  onresult: ((event: unknown) => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  onend: (() => void) | null = null
  localAtStart: boolean | null = null
  aborted = false
  #local = false
  get processLocally() { return this.#local }
  set processLocally(value: boolean) { this.#local = value }
  start() { this.localAtStart = this.processLocally; FakeRecognition.sessions.push(this) }
  stop() { this.onend?.() }
  abort() { this.aborted = true }
  /** Words arriving, even after the page has let go of the session. */
  hear(...words: string[]) { act(() => this.onresult?.({ results: words.map(transcript => [{ transcript }]) })) }
}

const browserSays = (...brands: string[]) =>
  Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { brands: brands.map(brand => ({ brand })) } })

const onSend = vi.fn()
function Composer({ initial = '', ...props }: { initial?: string } & Partial<React.ComponentProps<typeof RichTextInput>>) {
  const [text, setText] = useState(initial)
  return <RichTextInput value={text} onChange={setText} onSend={() => { onSend(text); setText('') }} currentUserId="u1" {...props} />
}

const field = () => screen.getByRole('textbox') as HTMLTextAreaElement
const mic = () => screen.findByRole('button', { name: 'Comment by voice' })
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

async function startListening() {
  fireEvent.click(await mic())
  expect(screen.getByRole('button', { name: 'Stop listening' })).toBeTruthy()
  return FakeRecognition.sessions.at(-1)!
}

describe('ADEV-1352: comment by voice', () => {
  beforeEach(() => {
    resetSpeechOffering()
    FakeRecognition.sessions = []
    FakeRecognition.available.mockReset().mockResolvedValue('available')
    FakeRecognition.install.mockReset().mockResolvedValue(true)
    onSend.mockReset()
    mocks.toast.mockReset()
    mocks.apiGet.mockReset().mockImplementation(async () => new Response(JSON.stringify({ speech: { model: {} } })))
    vi.stubGlobal('SpeechRecognition', FakeRecognition)
    browserSays('Chromium', 'Google Chrome')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'userAgentData')
  })

  it('adds spoken words after the typed text and sends with the usual button', async () => {
    render(<Composer initial="Typed first" />)
    const session = await startListening()
    session.hear('and then')
    session.hear('and then', ' spoken')
    expect(field().value).toBe('Typed first and then spoken')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('Typed first and then spoken')
  })

  it('only ever asks for and runs on-device recognition', async () => {
    render(<Composer />)
    const session = await startListening()
    expect(session.localAtStart).toBe(true)
    for (const [options] of FakeRecognition.available.mock.calls) expect(options.processLocally).toBe(true)
  })

  it('late words cannot refill a sent comment', async () => {
    render(<Composer />)
    const session = await startListening()
    session.hear('hello')
    const late = session.onresult!
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('hello')
    expect(session.aborted).toBe(true)
    // Even a result the browser had already queued for the old handler.
    act(() => late({ results: [[{ transcript: 'hello again' }]] }))
    expect(field().value).toBe('')
    expect(await mic()).toBeTruthy()
  })

  it('a field cleared from outside (reply and hand back) ends it too', async () => {
    const view = (value: string, onChange = vi.fn()) => <RichTextInput value={value} onChange={onChange} onSend={vi.fn()} currentUserId="u1" />
    const { rerender } = render(view(''))
    const session = await startListening()
    session.hear('done')
    rerender(view('done'))
    expect(session.aborted).toBe(false)
    rerender(view(''))
    expect(session.aborted).toBe(true)
  })

  it('editing the text ends it and keeps the edit', async () => {
    render(<Composer />)
    const session = await startListening()
    session.hear('helo')
    fireEvent.change(field(), { target: { value: 'hello' } })
    expect(session.aborted).toBe(true)
    session.hear('helo', ' there')
    expect(field().value).toBe('hello')
  })

  it('the stop button stops and keeps the words', async () => {
    render(<Composer />)
    const session = await startListening()
    session.hear('keep me')
    fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }))
    expect(field().value).toBe('keep me')
    expect(await mic()).toBeTruthy()
  })

  it('asks before downloading a language pack, and does not open the mic by itself afterwards', async () => {
    FakeRecognition.available.mockResolvedValue('downloadable')
    render(<Composer />)
    fireEvent.click(await mic())
    const agree = await screen.findByRole('button', { name: 'Download' })
    expect(FakeRecognition.install).not.toHaveBeenCalled()
    fireEvent.click(agree)
    await waitFor(() => expect(FakeRecognition.install).toHaveBeenCalledWith(expect.objectContaining({ processLocally: true })))
    await settle()
    expect(FakeRecognition.sessions).toHaveLength(0)
    await startListening()
  })

  it('says so when the microphone is blocked', async () => {
    render(<Composer />)
    const session = await startListening()
    act(() => { session.onerror!({ error: 'not-allowed' }); session.onend!() })
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('microphone is blocked') }))
    expect(await mic()).toBeTruthy()
  })

  describe('shows no mic', () => {
    const expectNoMic = async (props = {}) => {
      render(<Composer {...props} />)
      await settle()
      expect(screen.queryByTestId('dictation-button')).toBeNull()
    }

    it('where the browser has no speech recognition', async () => {
      vi.stubGlobal('SpeechRecognition', undefined)
      await expectNoMic()
      expect(mocks.apiGet).not.toHaveBeenCalled()
    })

    it('where recognition could only run on a server', async () => {
      vi.stubGlobal('SpeechRecognition', undefined)
      vi.stubGlobal('webkitSpeechRecognition', class { start() {} })
      await expectNoMic()
    })

    it('in a Chromium that is not Google Chrome, which crashes the tab when merely asked', async () => {
      browserSays('Chromium', 'Brave')
      await expectNoMic()
      expect(FakeRecognition.available).not.toHaveBeenCalled()
    })

    it('where no language pack exists', async () => {
      FakeRecognition.available.mockResolvedValue('unavailable')
      await expectNoMic()
    })

    it('where the deployment offers no speech', async () => {
      mocks.apiGet.mockImplementation(async () => new Response('{}'))
      await expectNoMic()
    })

    it('in list messages', () => expectNoMic({ attachSurface: 'listChat' }))
  })

  it("prefers the person's own region of the app's language", () => {
    expect(speechLanguages('en', ['fr-CA', 'en-GB', 'en'])).toEqual(['en-GB', 'en-US'])
    expect(speechLanguages('zh-TW', ['zh-CN'])).toEqual(['zh-TW'])
    expect(speechLanguages('de', [])).toEqual(['de-DE'])
  })
})
