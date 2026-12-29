"use client"

/**
 * Core's own words for a key web has no string for (ADEV-1450): a filter choice core added since
 * this build's locale files were written. The vendored catalog is ~45 KB a language, so it is
 * loaded only when `needed`. Null for a word that is not there or not loaded yet.
 */
import { useEffect, useState } from "react"
import { useLocale } from "@/lib/i18n/client"

export function useCoreWords(needed: boolean): (coreKey: string) => string | null {
  const locale = useLocale()
  const [words, setWords] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!needed) return
    let active = true
    import(`@/lib/i18n/core-strings/web/${locale}.json`)
      .then((file: { default: Record<string, string> }) => {
        if (active) setWords(file.default)
      })
      .catch(() => {
        // The choice stays out of the menu rather than showing its key.
      })
    return () => {
      active = false
    }
  }, [needed, locale])

  // The catalog spells `lists.created_date` as `lists_created_date`.
  return coreKey => words[coreKey.replaceAll(".", "_")] ?? null
}
