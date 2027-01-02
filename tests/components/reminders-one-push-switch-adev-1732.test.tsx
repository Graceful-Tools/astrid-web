/**
 * ADEV-1732: Reminders & Notifications had two push switches that could
 * disagree (the saved preference, and this browser's registration), and a
 * calendar "subscribe" link no calendar app could open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import RemindersSettings from '@/components/Settings/RemindersSettings'

vi.mock('@/hooks/use-toast', () => {
  const toast = vi.fn()
  return { useToast: () => ({ toast }) }
})

const ENDPOINT = 'https://push.example.test/this-browser'

let preference: boolean
let subscription: { endpoint: string; getKey: () => ArrayBuffer; unsubscribe: ReturnType<typeof vi.fn> } | null
let permission: NotificationPermission
let answer: NotificationPermission
let calls: Array<{ method: string; url: string; body?: any }>

function browserSubscription() {
  return {
    endpoint: ENDPOINT,
    getKey: () => new ArrayBuffer(2),
    unsubscribe: vi.fn(async () => {
      subscription = null
      return true
    }),
  }
}

const subscribe = vi.fn(async (_options: PushSubscriptionOptionsInit) => (subscription = browserSubscription()))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })

beforeEach(() => {
  preference = true
  subscription = null
  permission = 'default'
  answer = 'granted'
  calls = []

  vi.stubGlobal('Notification', {
    get permission() { return permission },
    requestPermission: vi.fn(async () => (permission = answer)),
  })
  vi.stubGlobal('PushManager', class {})
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      ready: Promise.resolve({
        pushManager: {
          getSubscription: async () => subscription,
          subscribe,
        },
      }),
    },
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method, url, body })
    if (url.includes('/reminder-settings')) {
      if (typeof body?.enablePushReminders === 'boolean') preference = body.enablePushReminders
      return json({
        enablePushReminders: preference,
        enableEmailReminders: true,
        defaultReminderTime: 60,
        enableDailyDigest: false,
        dailyDigestTime: '08:00',
        dailyDigestTimezone: 'UTC',
        enableCalendarSync: true,
        calendarSyncType: 'all',
      })
    }
    return json({})
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

const writes = (path: string) => calls.filter(c => c.method !== 'GET' && c.url.includes(path))

async function pushSwitch() {
  render(<RemindersSettings onNavigate={() => {}} />)
  const found = await screen.findAllByRole('switch', { name: /push/i })
  expect(found).toHaveLength(1)
  await waitFor(() => expect(found[0]).toBeEnabled())
  return found[0]
}

describe('ADEV-1732: one push switch on Reminders & Notifications', () => {
  it('draws one push section', async () => {
    await pushSwitch()
    expect(screen.getAllByText('Push Notifications')).toHaveLength(1)
  })

  it('is off when the preference is on but this browser is not registered', async () => {
    permission = 'granted'
    expect(await pushSwitch()).not.toBeChecked()
  })

  it('is off when this browser is registered but the preference is off', async () => {
    permission = 'granted'
    subscription = browserSubscription()
    preference = false
    expect(await pushSwitch()).not.toBeChecked()
  })

  it('turning it on registers this browser and saves the preference', async () => {
    preference = false
    const control = await pushSwitch()
    fireEvent.click(control)
    await waitFor(() => expect(control).toBeChecked())
    expect(writes('/push-subscriptions')).toMatchObject([{ method: 'POST', body: { endpoint: ENDPOINT } }])
    expect(preference).toBe(true)
  })

  it('registers with the deployment’s own push key when it has one', async () => {
    vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'self-hosted-key')
    const control = await pushSwitch()
    fireEvent.click(control)
    await waitFor(() => expect(control).toBeChecked())
    expect(subscribe).toHaveBeenLastCalledWith({ userVisibleOnly: true, applicationServerKey: 'self-hosted-key' })
  })

  it('turning it off unregisters this browser and leaves other devices alone', async () => {
    permission = 'granted'
    subscription = browserSubscription()
    const control = await pushSwitch()
    expect(control).toBeChecked()
    fireEvent.click(control)
    await waitFor(() => expect(control).not.toBeChecked())
    expect(subscription).toBeNull()
    expect(writes('/push-subscriptions')).toMatchObject([{ method: 'DELETE' }])
    expect(writes('/reminder-settings')).toEqual([])
    expect(preference).toBe(true)
  })

  it('stays off, and saves nothing, when the browser refuses permission', async () => {
    preference = false
    answer = 'denied'
    const control = await pushSwitch()
    fireEvent.click(control)
    expect(await screen.findByText(/Notifications are blocked/)).toBeInTheDocument()
    expect(control).not.toBeChecked()
    expect(control).toBeDisabled()
    expect(calls.filter(c => c.method !== 'GET')).toEqual([])
  })
})

describe('ADEV-1732: calendar', () => {
  it('keeps the file download and offers no subscription', async () => {
    render(<RemindersSettings onNavigate={() => {}} />)
    expect(await screen.findByRole('button', { name: /Download Calendar File/ })).toBeInTheDocument()
    expect(screen.queryByText(/subscri/i)).toBeNull()
  })
})
