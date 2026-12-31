"use client"

import dynamic from "next/dynamic"
import { loadWhenOnline } from "@/lib/load-when-online"

// Vercel Analytics and Speed Insights draw nothing and only inject their scripts from an
// effect, so they load after hydration instead of in every page's first load (ADEV-1496).
// A client component because the root layout is a server one, where `ssr: false` is refused.
const Analytics = dynamic(() => loadWhenOnline(() => import("@vercel/analytics/next")).then(m => m.Analytics), { ssr: false })
const SpeedInsights = dynamic(() => loadWhenOnline(() => import("@vercel/speed-insights/next")).then(m => m.SpeedInsights), { ssr: false })

export function DeferredVercelInsights() {
  return (
    <>
      <Analytics />
      <SpeedInsights />
    </>
  )
}
