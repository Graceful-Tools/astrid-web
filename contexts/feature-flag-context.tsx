'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import dynamic from 'next/dynamic'
import { featureRefreshPolicy, FEATURE_CACHE_TTL_MS } from '@/lib/feature-flag-lifecycle'
import type { FeatureKey } from '@/lib/feature-flags'

type EffectiveFeatures = Record<FeatureKey, boolean>
type Cache = { version: number; features: EffectiveFeatures; updatedAt: number; etag?: string }
// Every key defaults to false except public_lists, which is on until an admin turns it off (ADEV-884), so a client that has not yet loaded flags draws
// no gated UI. Record<FeatureKey, boolean> makes adding a key to FEATURE_KEYS a
// compile error here rather than a silently-missing default.
const DEFAULTS: EffectiveFeatures = { google_tasks: false, project_mode: false, task_cost: false, goal_signals: false, public_lists: true }
// `ready` is false until this person's flags are known (cache read or first fetch settled); until then every gated key reads as its default (ADEV-1084).
interface FeatureFlagContextValue { isEnabled: (key: FeatureKey) => boolean; ready?: boolean }
const FeatureFlagContext = createContext<FeatureFlagContextValue>({ isEnabled: (key: FeatureKey) => DEFAULTS[key], ready: true })
// The SSE subscription, loaded after hydration so the SSE manager is not first-load JS (AWTD-1604).
// Mounted only while signed in, exactly when the subscription used to be enabled.
const FeatureFlagSSEListener = dynamic(() => import('./feature-flag-sse-listener').then(m => m.FeatureFlagSSEListener), { ssr: false })

function idle(callback: () => void): () => void {
  if ('requestIdleCallback' in window) {
    const id = window.requestIdleCallback(callback, { timeout: 3000 })
    return () => window.cancelIdleCallback(id)
  }
  const id = globalThis.setTimeout(callback, 1)
  return () => globalThis.clearTimeout(id)
}

export function FeatureFlagProvider({ children }: { children: React.ReactNode }) {
  const { data: session } = useSession()
  const userId = session?.user?.id
  const [features, setFeatures] = useState<EffectiveFeatures>(DEFAULTS)
  const [ready, setReady] = useState(false)
  const cacheRef = useRef<Cache | null>(null)
  const inFlight = useRef<Promise<void> | null>(null)
  const refreshEligible = useRef(false)

  const refresh = useCallback((force = false) => {
    if (!userId || !refreshEligible.current || inFlight.current) return inFlight.current ?? Promise.resolve()
    if (!force && cacheRef.current && Date.now() - cacheRef.current.updatedAt < FEATURE_CACHE_TTL_MS) return Promise.resolve()
    inFlight.current = fetch('/api/v1/features', {
      credentials: 'include',
      headers: cacheRef.current?.etag ? { 'If-None-Match': cacheRef.current.etag } : {},
    }).then(async response => {
      if (response.status === 304 && cacheRef.current) {
        cacheRef.current = { ...cacheRef.current, updatedAt: Date.now() }
      } else if (response.ok) {
        const body = await response.json()
        const next: Cache = {
          version: body.version,
          features: { ...DEFAULTS, ...body.features },
          updatedAt: Date.now(),
          etag: response.headers.get('etag') ?? undefined,
        }
        cacheRef.current = next
        setFeatures(next.features)
        localStorage.setItem(`astrid.featureFlags.${userId}`, JSON.stringify(next))
      }
    }).catch(() => {}).finally(() => { inFlight.current = null; setReady(true) })
    return inFlight.current
  }, [userId])

  useEffect(() => {
    if (!userId) { setFeatures(DEFAULTS); setReady(false); cacheRef.current = null; refreshEligible.current = false; return }
    const cacheKey = `astrid.featureFlags.${userId}`
    const launchKey = 'astrid.featureFlags.launchCount'
    let cached: Cache | null = null
    try { cached = JSON.parse(localStorage.getItem(cacheKey) ?? 'null') } catch { cached = null }
    cacheRef.current = cached
    setFeatures(cached?.features ?? DEFAULTS)
    if (cached) setReady(true)
    const launchCount = Number(localStorage.getItem(launchKey) ?? '0')
    const policy = featureRefreshPolicy({ launchCount, cacheUpdatedAt: cached?.updatedAt ?? null, now: Date.now() })
    refreshEligible.current = launchCount > 0 || cached === null
    localStorage.setItem(launchKey, String(policy.nextLaunchCount))
    if (policy.shouldFetch) return idle(() => { void refresh() })
  }, [userId, refresh])

  useEffect(() => {
    const visible = () => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', visible)
    return () => document.removeEventListener('visibilitychange', visible)
  }, [refresh])

  const onFlagsVersion = useCallback((version: number) => {
    if (version > (cacheRef.current?.version ?? 0)) void refresh(true)
  }, [refresh])

  const value = useMemo(() => ({ isEnabled: (key: FeatureKey) => features[key] ?? DEFAULTS[key], ready }), [features, ready])
  return (
    <FeatureFlagContext.Provider value={value}>
      {userId && <FeatureFlagSSEListener onVersion={onFlagsVersion} />}
      {children}
    </FeatureFlagContext.Provider>
  )
}

export function useFeatureFlags() {
  return useContext(FeatureFlagContext)
}
