import type { ReactNode } from "react"

/** The centred column every settings page lays its cards out in. */
export function SettingsColumn({ children }: { children: ReactNode }) {
  return <div className="max-w-sm sm:max-w-2xl mx-auto space-y-4 sm:space-y-6">{children}</div>
}
