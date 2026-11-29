"use client"

/**
 * The fields a custom endpoint needs, opened inline in the row that wants it (ADEV-475): its URL and
 * a key. The key is stored encrypted and never shown again, so nothing here ever displays one.
 */
import React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useTranslations } from "@/lib/i18n/client"

interface ConnectFieldsProps {
  busy: boolean
  onConnect: (fields: { endpointUrl: string; credential?: string }) => void
}

export function ConnectFields({ busy, onConnect }: ConnectFieldsProps) {
  const { t } = useTranslations()
  const [endpointUrl, setEndpointUrl] = React.useState("")
  const [credential, setCredential] = React.useState("")
  return (
    <div className="space-y-2" data-testid="connect-fields">
      <Input
        value={endpointUrl}
        placeholder={t("projectMode.connections.endpointLabel")}
        aria-label={t("projectMode.connections.endpointLabel")}
        onChange={event => setEndpointUrl(event.target.value)}
      />
      <Input
        type="password"
        autoComplete="off"
        value={credential}
        placeholder={t("projectMode.connections.credentialLabel")}
        aria-label={t("projectMode.connections.credentialLabel")}
        onChange={event => setCredential(event.target.value)}
      />
      <Button
        type="button"
        size="sm"
        disabled={busy || !endpointUrl.trim()}
        onClick={() => onConnect({ endpointUrl: endpointUrl.trim(), ...(credential ? { credential } : {}) })}
      >
        {t("projectMode.goals.sourceConnect")}
      </Button>
    </div>
  )
}
