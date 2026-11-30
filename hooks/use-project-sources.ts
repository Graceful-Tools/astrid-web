"use client"

/**
 * A project's outside data sources, for the rows that read from them (ADEV-475): the goals and
 * guardrails editor and the "How ideas are judged" row. There is no sources screen; a row connects a
 * service where it needs one, and the connector id never reaches a person.
 *
 * `connectors` is null while loading, and stays null when the read is refused (capability off, or the
 * caller is not an owner or admin), so a row simply draws nothing. A credential is sent once and never
 * read back: a view says only that one is stored.
 */
import React from "react"
import { apiDelete, apiGet, apiPost } from "@/lib/api"
import type { ConnectorTestView, ConnectorView } from "@/services/project-connectors.service"

export const CUSTOM_SERVICE = "custom"
/** The estimator every deployment has by default. It needs no connector, so it is not offered. */
const BUILTIN_ESTIMATOR = "builtin"

export type SourceKind = ConnectorView["kind"]
export interface SourceService {
  key: string
  name: string
}
export interface SourcesOffering {
  services: Record<SourceKind, SourceService[]>
  customEndpoints: boolean
}

const NO_OFFERING: SourcesOffering = { services: { metric: [], experiment: [], estimator: [] }, customEndpoints: false }
const listOf = (value: unknown): SourceService[] => (Array.isArray(value) ? value : [])

export interface ConnectInput {
  kind: SourceKind
  serviceKey: string
  endpointUrl?: string
  credential?: string
}

/** `projectId` is null for a list whose goals have not been saved yet (ADEV-476): no project, so no sources. */
export function useProjectSources(projectId: string | null) {
  const base = `/api/v1/projects/${encodeURIComponent(projectId ?? "")}/connectors`
  const [connectors, setConnectors] = React.useState<ConnectorView[] | null>(null)
  const [offering, setOffering] = React.useState<SourcesOffering>(NO_OFFERING)

  React.useEffect(() => {
    if (!projectId) {
      setConnectors(null)
      return
    }
    let active = true
    ;(async () => {
      try {
        const [list, caps] = await Promise.all([apiGet(base), apiGet("/api/v1/capabilities")])
        const listBody = await list.json()
        const signals = (await caps.json())?.goalSignals
        if (!active) return
        setOffering({
          services: {
            metric: listOf(signals?.metricSources),
            experiment: listOf(signals?.experimentSources),
            estimator: listOf(signals?.estimators).filter(service => service.key !== BUILTIN_ESTIMATOR),
          },
          customEndpoints: signals?.customEndpoints === true,
        })
        setConnectors(Array.isArray(listBody?.connectors) ? listBody.connectors : [])
      } catch {
        if (active) setConnectors(null)
      }
    })()
    return () => {
      active = false
    }
  }, [base, projectId])

  const record = (view: ConnectorView) =>
    setConnectors(current => {
      const rest = (current ?? []).filter(c => c.id !== view.id)
      return [...rest, { ...view, usedBy: view.usedBy ?? current?.find(c => c.id === view.id)?.usedBy }]
    })

  /** Create the connector; throws when the server refuses it. */
  const connect = async ({ kind, serviceKey, endpointUrl, credential }: ConnectInput): Promise<ConnectorView> => {
    const custom = serviceKey === CUSTOM_SERVICE
    const response = await apiPost(base, {
      kind,
      serviceKey,
      ...(custom ? { endpointUrl: endpointUrl?.trim(), ...(credential ? { credential } : {}) } : {}),
    })
    const created = (await response.json()) as ConnectorView
    record(created)
    return created
  }

  /** Call the service once and record how it went. A failed call is `ok: false`; only a thrown request is an error. */
  const test = async (id: string, metricKey?: string): Promise<ConnectorTestView> => {
    const response = await apiPost(`${base}/${encodeURIComponent(id)}/test`, metricKey ? { metricKey } : {})
    const body = (await response.json()) as ConnectorTestView
    if (body?.connector) record(body.connector)
    return body
  }

  const remove = async (id: string) => {
    await apiDelete(`${base}/${encodeURIComponent(id)}`)
    setConnectors(current => (current ?? []).filter(c => c.id !== id))
  }

  return { connectors, offering, connect, test, remove }
}

export type ProjectSources = ReturnType<typeof useProjectSources>
