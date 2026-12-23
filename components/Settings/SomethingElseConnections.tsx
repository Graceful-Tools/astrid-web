"use client"

/**
 * "Something else" under Can access Astrid: the developer tools that used to
 * be the Connections page's collapsed Developer card (ADEV-413). Hand-made
 * OAuth apps and the OpenAPI / GPT-actions hand-off are for a script, a server
 * or your own app, so they stay reachable but no longer lead the page.
 */

import { BRAND } from '@/lib/brand/config'
import { useEffect, useRef, useState } from "react"
import { COPY_FEEDBACK_MS } from "@/lib/touch-timing"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { OAuthAppManager } from "@/components/oauth-app-manager"
import { useTranslations } from "@/lib/i18n/client"
import { Check, ChevronDown, ChevronUp, Code2, Copy } from "lucide-react"
import Link from "next/link"
import { toast } from '@/hooks/use-toast'

type CopyFieldProps = {
  label: string
  value: string
  field: string
  onCopy: (value: string, field: string) => Promise<void>
  copiedField: string | null
}

const CopyField = ({ label, value, field, onCopy, copiedField }: CopyFieldProps) => {
  const { t } = useTranslations()
  return (
  <div className="flex items-center gap-2">
    <div className="flex-1">
      <div className="text-xs uppercase tracking-wide theme-text-muted mb-1">{label}</div>
      <div className="font-mono text-xs sm:text-sm theme-bg-tertiary rounded px-2 py-1 break-all">
        {value}
      </div>
    </div>
    <Button
      variant="outline"
      size="icon"
      className="shrink-0"
      onClick={() => onCopy(value, field)}
      aria-label={t("settingsPages.connections.developer.copyField", { label })}
    >
      {copiedField === field ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
    </Button>
  </div>
  )
}

/**
 * The OpenAPI / GPT-actions hand-off: the URLs an assistant that does not
 * speak MCP needs. MCP connect snippets are NOT repeated here — the agents
 * page and /docs/loops own them, and a second copy is how they drift.
 */
function OpenApiIntegration() {
  const { t } = useTranslations()
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const defaultOrigin = process.env.NEXT_PUBLIC_BASE_URL || `https://${BRAND.domain}`
  const [hostOrigin, setHostOrigin] = useState(defaultOrigin)

  useEffect(() => {
    if (typeof window !== "undefined") {
      setHostOrigin(`${window.location.protocol}//${window.location.host}`)
    }
  }, [])

  const copyValue = async (value: string, field: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedField(field)
      toast.success(t("common.copiedToClipboard"))
      setTimeout(() => setCopiedField(null), COPY_FEEDBACK_MS)
    } catch (error) {
      console.error("Failed to copy", error)
      toast.error(t("common.unableToCopy"))
    }
  }

  const fields = [
    { label: t("settingsPages.aiIntegrations.step1.redirectUri"), value: "https://chat.openai.com/aip/api/v1/oauth/callback", field: "redirect" },
    { label: t("settingsPages.aiIntegrations.step1.scopes"), value: "tasks:read tasks:write lists:read comments:write", field: "scopes" },
    { label: t("settingsPages.aiIntegrations.step2.manifestUrl"), value: `${hostOrigin}/.well-known/ai-plugin.json`, field: "manifest" },
    { label: t("settingsPages.aiIntegrations.step2.openapiSpec"), value: `${hostOrigin}/.well-known/astrid-openapi.yaml`, field: "openapi" },
    { label: t("settingsPages.aiIntegrations.step2.authUrl"), value: `${hostOrigin}/oauth/authorize`, field: "authUrl" },
    { label: t("settingsPages.aiIntegrations.step2.tokenUrl"), value: `${hostOrigin}/api/v1/oauth/token`, field: "tokenUrl" },
  ]

  return (
    <div className="border-t theme-border pt-4 space-y-3">
      <div className="flex items-center space-x-2">
        <Badge variant="outline" className="text-xs">{t("settingsPages.aiIntegrations.step2.badge")}</Badge>
        <span className="font-medium theme-text-primary">{t("settingsPages.aiIntegrations.step2.title")}</span>
      </div>
      <p className="text-sm theme-text-muted">{t("settingsPages.aiIntegrations.step1.description")}</p>
      <div className="grid gap-3">
        {fields.map(f => (
          <CopyField key={f.field} {...f} onCopy={copyValue} copiedField={copiedField} />
        ))}
      </div>
      <div className="flex flex-wrap gap-2 pt-2">
        <Button variant="outline" size="sm" asChild>
          <Link href="/settings/api-testing">{t("settingsPages.connections.developer.openTester")}</Link>
        </Button>
        <Button variant="outline" size="sm" asChild>
          <Link href="https://chat.openai.com/gpts/editor" target="_blank" rel="noreferrer">
            {t("settingsPages.aiIntegrations.moreDetails.openBuilderButton")}
          </Link>
        </Button>
      </div>
    </div>
  )
}

export function SomethingElseConnections({ openRequest }: { openRequest?: number | null } = {}) {
  const { t } = useTranslations()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  // "Something else → OAuth app" in the Add flow asks for this section to open.
  useEffect(() => {
    if (!openRequest) return
    setOpen(true)
    ref.current?.scrollIntoView?.({ block: 'start' })
  }, [openRequest])

  return (
    <div ref={ref} className="rounded-lg border theme-border">
      <button
        type="button"
        aria-expanded={open}
        data-testid="something-else-toggle"
        className="w-full flex items-center justify-between gap-3 p-3 text-left"
        onClick={() => setOpen(!open)}
      >
        <div className="flex items-center gap-3 min-w-0">
          <Code2 className="w-5 h-5 theme-text-muted shrink-0" />
          <div className="min-w-0">
            <div className="text-sm font-medium theme-text-primary">
              {t("settingsPages.agentsConnections.somethingElse.title")}
            </div>
            <p className="text-xs theme-text-muted">
              {t("settingsPages.agentsConnections.somethingElse.description")}
            </p>
          </div>
        </div>
        {open ? <ChevronUp className="w-4 h-4 shrink-0" /> : <ChevronDown className="w-4 h-4 shrink-0" />}
      </button>
      {open && (
        <div className="space-y-6 border-t theme-border p-3">
          <div className="flex flex-wrap gap-2">
            <Link href="/docs" className="text-xs text-brand hover:underline">
              {t("settingsPages.connections.developer.apiDocs")}
            </Link>
            <span className="text-xs theme-text-muted">&middot;</span>
            <Link href="/docs" className="text-xs text-brand hover:underline">
              {t("settingsPages.connections.developer.integrationGuide")}
            </Link>
          </div>
          <OAuthAppManager />
          <OpenApiIntegration />
        </div>
      )}
    </div>
  )
}
