"use client"

/**
 * The tabs inside a settings modal: a list's settings and a project's (ADEV-1632). The segments stay
 * put while the tab scrolls, as on the iPad. On a phone each is as wide as its word, so five fit.
 * The caller says which tabs there are and draws a `TabsContent` for each.
 */
import type { ReactNode } from "react"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"

interface SettingsTabsProps<Id extends string> {
  tabs: ReadonlyArray<{ id: Id; title: string }>
  active: Id
  onChange: (id: Id) => void
  children: ReactNode
}

export function SettingsTabs<Id extends string>({ tabs, active, onChange, children }: SettingsTabsProps<Id>) {
  return (
    <Tabs value={active} onValueChange={value => onChange(value as Id)} className="w-full">
      {/* One pixel up: at a phone's fractional pixels the tab showed through above the bar. */}
      <div className="sticky -top-px z-10 p-4 border-b theme-border theme-bg-primary">
        <TabsList className="flex w-full">
          {tabs.map(({ id, title }) => (
            <TabsTrigger key={id} value={id} className="min-w-0 flex-auto px-2 text-xs sm:flex-1">
              <span className="truncate">{title}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <div className="p-4 pb-40 md:pb-4">{children}</div>
    </Tabs>
  )
}
