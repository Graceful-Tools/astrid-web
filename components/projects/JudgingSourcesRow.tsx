"use client"

/**
 * The outside services that judge an idea (ADEV-475), one row each under "How ideas are judged":
 * the experiment service a task's result can wait on, and the service that estimates a task. They are
 * not goal readings, so they do not live with "Read it from"; they connect the same way, inline, with
 * no sources screen. A service already connected shows with a remove button; the select offers the
 * rest. Draws nothing for a kind the deployment has no service for, or when the read was refused.
 */
import React from "react"
import { Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useTranslations } from "@/lib/i18n/client"
import { CUSTOM_SERVICE, useProjectSources, type SourceKind } from "@/hooks/use-project-sources"
import { ConnectFields } from "@/components/projects/ConnectFields"

const KINDS: SourceKind[] = ["experiment", "estimator"]

interface JudgingSourcesRowProps {
  projectId: string | null
}

export function JudgingSourcesRow({ projectId }: JudgingSourcesRowProps) {
  const { t } = useTranslations()
  const { connectors, offering, connect, remove } = useProjectSources(projectId)
  const [custom, setCustom] = React.useState<SourceKind | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [failed, setFailed] = React.useState(false)

  if (connectors === null) return null

  const attach = async (kind: SourceKind, serviceKey: string, fields?: { endpointUrl: string; credential?: string }) => {
    setBusy(true)
    setFailed(false)
    try {
      await connect({ kind, serviceKey, ...fields })
      setCustom(null)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const detach = async (id: string) => {
    setFailed(false)
    try {
      await remove(id)
    } catch {
      setFailed(true)
    }
  }

  const rows = KINDS.map(kind => {
    const own = connectors.filter(c => c.kind === kind)
    const taken = new Set(own.map(c => c.serviceKey))
    const services = offering.services[kind].filter(service => !taken.has(service.key))
    const customOffered = offering.customEndpoints && kind === "experiment"
    return { kind, own, services, customOffered }
  }).filter(row => row.own.length > 0 || row.services.length > 0 || row.customOffered)
  if (!rows.length) return null

  return (
    <div className="space-y-3" data-testid="project-judging-sources">
      {rows.map(({ kind, own, services, customOffered }) => (
        <div key={kind} className="space-y-1" data-testid={`project-judging-source-${kind}`}>
          <span className="block text-xs theme-text-secondary">{t(`projectMode.connections.kind.${kind}`)}</span>
          {own.map(connector => (
            <div key={connector.id} className="flex items-center gap-2 text-sm" data-testid="project-judging-connector">
              <span className="min-w-0 flex-1 truncate">
                {connector.name}
                <span className="ml-2 text-xs theme-text-secondary">
                  {connector.state === "ok" ? t("projectMode.connections.stateOk") : t("projectMode.connections.stateError")}
                  {connector.hasCredential ? ` · ${t("projectMode.connections.credentialStored")}` : ""}
                </span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t("projectMode.connections.remove")}
                title={t("projectMode.connections.remove")}
                onClick={() => void detach(connector.id)}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ))}
          {(services.length > 0 || customOffered) && (
            <Select
              value=""
              disabled={busy}
              onValueChange={next => (next === CUSTOM_SERVICE ? setCustom(kind) : (setCustom(null), void attach(kind, next)))}
            >
              <SelectTrigger aria-label={t(`projectMode.connections.kind.${kind}`)} data-testid={`project-judging-add-${kind}`}>
                <SelectValue placeholder={t("projectMode.connections.serviceLabel")} />
              </SelectTrigger>
              <SelectContent>
                {services.map(service => (
                  <SelectItem key={service.key} value={service.key}>{service.name}</SelectItem>
                ))}
                {customOffered && <SelectItem value={CUSTOM_SERVICE}>{t("projectMode.connections.customOption")}</SelectItem>}
              </SelectContent>
            </Select>
          )}
          {custom === kind && <ConnectFields busy={busy} onConnect={fields => void attach(kind, CUSTOM_SERVICE, fields)} />}
        </div>
      ))}
      {failed && <p role="alert" className="text-xs text-danger">{t("projectMode.goals.sourceConnectFailed")}</p>}
    </div>
  )
}
