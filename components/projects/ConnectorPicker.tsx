"use client"

/**
 * "Read it from" (ADEV-475): choose a service, connecting it right here when the project has not yet,
 * then name the metric. Nobody sees or types a connector id. A service the project already reads is
 * simply offered; a registry service connects on the spot (the environment holds its credential); a
 * custom endpoint opens its URL and key fields in the row. The outcome of a test shows in place.
 * Draws nothing when the project's sources are unavailable (the read was refused).
 */
import React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useTranslations } from "@/lib/i18n/client"
import { FIELD_MAX_CHARS } from "@/lib/goals-guardrails"
import { CUSTOM_SERVICE, type ProjectSources } from "@/hooks/use-project-sources"
import { ConnectFields } from "@/components/projects/ConnectFields"

export interface MetricSourceValue {
  connectorId: string
  metricKey: string
}

interface ConnectorPickerProps {
  sources: ProjectSources
  /** Unique per row: the ids of the labelled fields. */
  idPrefix: string
  source: MetricSourceValue | undefined
  /** `undefined` clears the source. */
  onChange: (source: MetricSourceValue | undefined) => void
}

const NONE = "none"
const EXISTING = "c:"
const SERVICE = "s:"

export function ConnectorPicker({ sources, idPrefix, source, onChange }: ConnectorPickerProps) {
  const { t } = useTranslations()
  const { connectors, offering, connect, test } = sources
  const [custom, setCustom] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [status, setStatus] = React.useState<{ ok: boolean; text: string } | null>(null)

  if (connectors === null) return null
  const metrics = connectors.filter(c => c.kind === "metric")
  const connected = new Set(metrics.map(c => c.serviceKey))
  const unconnected = offering.services.metric.filter(service => !connected.has(service.key))
  const selected = custom ? CUSTOM_SERVICE : source?.connectorId ? `${EXISTING}${source.connectorId}` : ""
  const metricKey = source?.metricKey ?? ""

  /** Say how a test went, in the row. The reading is shown when a metric was asked for. */
  const report = async (id: string, key?: string) => {
    try {
      const result = await test(id, key)
      const value = result.reading?.value
      if (!result.ok) setStatus({ ok: false, text: t("projectMode.connections.testFailed") })
      else if (key && value === undefined) setStatus({ ok: false, text: t("projectMode.goals.sourceNoValue") })
      else
        setStatus({
          ok: true,
          text:
            key && value !== undefined
              ? t("projectMode.goals.sourceReading", { value: `${value}${result.reading?.unit ? ` ${result.reading.unit}` : ""}` })
              : t("projectMode.connections.testOk"),
        })
    } catch {
      setStatus({ ok: false, text: t("projectMode.connections.testFailed") })
    }
  }

  const attach = async (input: { serviceKey: string; endpointUrl?: string; credential?: string }) => {
    setBusy(true)
    setStatus(null)
    try {
      const created = await connect({ kind: "metric", ...input })
      setCustom(false)
      onChange({ connectorId: created.id, metricKey })
      await report(created.id)
    } catch {
      setStatus({ ok: false, text: t("projectMode.goals.sourceConnectFailed") })
    } finally {
      setBusy(false)
    }
  }

  const choose = (next: string) => {
    setStatus(null)
    if (next === CUSTOM_SERVICE) return setCustom(true)
    setCustom(false)
    if (next === NONE) return onChange(undefined)
    if (next.startsWith(EXISTING)) return onChange({ connectorId: next.slice(EXISTING.length), metricKey })
    if (next.startsWith(SERVICE)) void attach({ serviceKey: next.slice(SERVICE.length) })
  }

  return (
    <div className="space-y-2" data-testid="connector-picker">
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-connector`} className="block text-xs theme-text-secondary">
            {t("projectMode.goals.fromConnectorLabel")}
          </label>
          <Select value={selected} onValueChange={choose} disabled={busy}>
            <SelectTrigger id={`${idPrefix}-connector`} data-testid="connector-picker-service">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{t("projectMode.goals.sourceNone")}</SelectItem>
              {metrics.map(c => (
                <SelectItem key={c.id} value={`${EXISTING}${c.id}`}>{c.name}</SelectItem>
              ))}
              {unconnected.map(service => (
                <SelectItem key={service.key} value={`${SERVICE}${service.key}`}>{service.name}</SelectItem>
              ))}
              {offering.customEndpoints && <SelectItem value={CUSTOM_SERVICE}>{t("projectMode.connections.customOption")}</SelectItem>}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-metric-key`} className="block text-xs theme-text-secondary">
            {t("projectMode.goals.fromKeyLabel")}
          </label>
          <Input
            id={`${idPrefix}-metric-key`}
            value={metricKey}
            maxLength={FIELD_MAX_CHARS}
            disabled={!source?.connectorId}
            onChange={event => onChange({ connectorId: source?.connectorId ?? "", metricKey: event.target.value })}
          />
        </div>
      </div>
      {custom && <ConnectFields busy={busy} onConnect={fields => attach({ serviceKey: CUSTOM_SERVICE, ...fields })} />}
      {source?.connectorId && !custom && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !metricKey.trim()}
          data-testid="connector-picker-test"
          onClick={() => void report(source.connectorId, metricKey.trim())}
        >
          {t("projectMode.connections.test")}
        </Button>
      )}
      {status && (
        <p role="status" className={`text-xs ${status.ok ? "theme-text-secondary" : "text-danger"}`} data-testid="connector-picker-status">
          {status.text}
        </p>
      )}
    </div>
  )
}
