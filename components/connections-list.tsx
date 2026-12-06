"use client"

/**
 * Everything that can act as this account, with a way to stop each one.
 *
 * One list over five credential sources (GET /api/v1/users/me/connections),
 * shown as the three things they really are: apps (client id + secret,
 * whoever owns them), access tokens, and the webhook server. The first three
 * sources are one `OAuthClient` table differing only in ownership, so they
 * share a section and wear their owner as a badge instead of masquerading as
 * three types (AWTD-981). Each row says which identity it authors as, because
 * that is what an audit answers. Rows the agents page owns say so and link
 * there rather than pretending to manage them here.
 *
 * An app you made yourself also offers "Edit permissions" (AWTD-1513: "the
 * connection edit cards didn't show how to edit scope"), opening the same
 * per-scope editor the developer section uses. Only `oauthClient` rows: the
 * other app owners' clients are not the reader's to widen, and the server
 * would refuse them anyway.
 *
 * An access token also offers "Rotate" (AWTD-1567): a new secret with the same
 * grant, the old one revoked, the new one shown once. Its row says whether it
 * is unscoped (full access), scoped, or scoped and held to those scopes now.
 *
 * So does an app you made yourself (ADEV-641: Jon found no way to rotate the
 * "Fixall scripts and Actions" secret from its row). It opens the same overlap
 * picker the developer panel uses, so the old secret can keep working while
 * consumers are updated, and shows the new secret once.
 *
 * The list also reviews itself: `reviewConnections` turns the Created and
 * Last used dates into the recommendation the reader came for — which of
 * these can go — and the count at the top says how much there is to do
 * before any of the rows are read.
 */

import { useEffect, useMemo, useState, type ComponentProps, type Dispatch, type SetStateAction } from 'react'
import { Loader2, RefreshCw, ShieldOff, ShieldPlus } from 'lucide-react'
import { toast } from '@/hooks/use-toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { apiCall, apiDelete, apiGet, apiPost } from '@/lib/api'
import { CredentialField, copyCredential } from '@/components/credential-field'
import { OAuthScopeGroupDialog } from '@/components/oauth-scope-group-dialog'
import { OAuthRotateSecretDialog } from '@/components/oauth-rotate-secret-dialog'
import { rotateRequestBody } from '@/lib/oauth/secret-overlap-options'
import { useTranslations } from '@/lib/i18n/client'
import { connectionKey, reviewConnections } from '@/lib/connections/review-connections'
import { groupByCategory } from '@/lib/connections/connection-taxonomy'
import type {
  V1AccessTokenRotateResponse,
  V1Connection,
  V1ConnectionsResponse,
} from '@/lib/api-contracts/v1-ios-shapes'

const STATUS_TINT: Record<V1Connection['status'], string> = {
  active: 'bg-success text-success-foreground',
  expired: 'text-warning',
  disabled: '',
}

/** Which of the three access-token states a row is in (AWTD-1567). */
function tokenScopeKey(connection: V1Connection): string {
  if (!connection.detail?.scoped) return 'unscoped'
  return connection.detail.scopeEnforced ? 'enforced' : 'recorded'
}

function formatDate(value: string | null, never: string): string {
  return value ? new Date(value).toLocaleDateString() : never
}

export interface ConnectionsSource {
  /** `null` while the first load is in flight. */
  connections: V1Connection[] | null
  setConnections: Dispatch<SetStateAction<V1Connection[] | null>>
  reload: () => Promise<void>
}

/**
 * One fetch of the connections, shared by every list that renders a slice of
 * it. The Agents & Connections page shows each connection exactly once, in the
 * section it belongs to, so the slices must come from the same rows.
 */
export function useConnectionsSource(): ConnectionsSource {
  const { t } = useTranslations()
  const [connections, setConnections] = useState<V1Connection[] | null>(null)

  const reload = () =>
    apiGet('/api/v1/users/me/connections')
      .then(res => res.json())
      .then((data: V1ConnectionsResponse) => setConnections(data.connections ?? []))
      .catch(() => {
        toast.error(t('settingsPages.connections.loadError'))
        setConnections([])
      })

  useEffect(() => {
    reload()
    // Load once: `t` is not a stable identity across renders, and a fetch
    // keyed on it would reset the list after every revoke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { connections, setConnections, reload }
}

export function ConnectionsList() {
  const source = useConnectionsSource()
  return <ConnectionsListView source={source} />
}

interface ConnectionsListViewProps {
  source: ConnectionsSource
  /** Which rows this list shows; the rest belong to another section. */
  include?: (connection: V1Connection) => boolean
  /** Render nothing, not the empty message, when no row is included. */
  hideWhenEmpty?: boolean
}

export function ConnectionsListView({ source, include, hideWhenEmpty }: ConnectionsListViewProps) {
  const { t } = useTranslations()
  const { connections: allConnections, setConnections, reload: load } = source
  const connections = useMemo(
    () => (allConnections && include ? allConnections.filter(include) : allConnections),
    [allConnections, include]
  )
  const [pending, setPending] = useState<V1Connection | null>(null)
  const [revoking, setRevoking] = useState(false)
  const [rotateTarget, setRotateTarget] = useState<V1Connection | null>(null)
  const [rotating, setRotating] = useState(false)
  const [rotateClient, setRotateClient] = useState<V1Connection | null>(null)
  // The replacement shown once: an access token, or an app's client secret.
  const [rotated, setRotated] = useState<{ value: string; kind: 'token' | 'clientSecret' } | null>(null)
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [scopeClient, setScopeClient] = useState<ComponentProps<typeof OAuthScopeGroupDialog>['client']>(null)

  // Recomputed from the rows in hand, so revoking one takes it out of the
  // count without another round trip.
  const reviews = useMemo(
    () => new Map(reviewConnections(connections ?? []).map(review => [connectionKey(review), review])),
    [connections]
  )

  // The row carries scopes but not the group the client follows, so read the
  // client itself rather than guess — the editor starts from the real row.
  const editPermissions = async (clientId: string) => {
    try {
      const res = await apiGet(`/api/v1/oauth/clients/${clientId}`)
      const data = await res.json()
      setScopeClient(data.client)
    } catch {
      toast.error(t('settingsPages.connections.permissions.loadError'))
    }
  }

  const revoke = async () => {
    if (!pending) return
    const target = pending
    setRevoking(true)
    try {
      await apiDelete(`/api/v1/users/me/connections/${target.kind}/${target.id}`)
      setConnections(prev => (prev ?? []).filter(c => !(c.kind === target.kind && c.id === target.id)))
      toast.success(t('settingsPages.connections.revoked'))
      setPending(null)
    } catch {
      toast.error(t('settingsPages.connections.revokeError'))
    } finally {
      setRevoking(false)
    }
  }

  const rotate = async () => {
    if (!rotateTarget) return
    setRotating(true)
    try {
      const res = await apiPost(`/api/v1/users/me/access-tokens/${rotateTarget.id}/rotate`, {})
      const data = (await res.json()) as V1AccessTokenRotateResponse
      if (!res.ok || !data.token) throw new Error('rotate failed')
      setRotateTarget(null)
      setRotated({ value: data.token, kind: 'token' })
      load()
    } catch {
      toast.error(t('settingsPages.connections.rotate.error'))
    } finally {
      setRotating(false)
    }
  }

  const rotateClientSecret = async (overlapHours: number) => {
    const clientId = rotateClient?.detail?.clientId
    setRotateClient(null)
    if (!clientId) return
    try {
      const res = await apiCall(`/api/v1/oauth/clients/${clientId}/rotate-secret`, {
        method: 'POST',
        body: rotateRequestBody(overlapHours),
      })
      const data = (await res.json()) as { clientSecret?: string }
      if (!res.ok || !data.clientSecret) throw new Error('rotate failed')
      setRotated({ value: data.clientSecret, kind: 'clientSecret' })
    } catch {
      toast.error(t('settingsPages.connections.rotate.error'))
    }
  }

  const copyRotated = async (text: string, field: string) => {
    await copyCredential(text)
    setCopiedField(field)
  }

  if (connections === null) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="w-5 h-5 animate-spin theme-text-muted" />
      </div>
    )
  }

  if (connections.length === 0) {
    if (hideWhenEmpty) return null
    return (
      <p className="text-sm theme-text-muted text-center py-6">
        {t('settingsPages.connections.empty')}
      </p>
    )
  }

  const never = t('settingsPages.connections.columns.never')

  return (
    <div className="space-y-2">
      {reviews.size > 0 && (
        <p data-testid="connections-review-summary" className="text-sm text-warning">
          {reviews.size === 1
            ? t('settingsPages.connections.review.summaryOne')
            : t('settingsPages.connections.review.summaryMany', { count: String(reviews.size) })}
        </p>
      )}
      {groupByCategory(connections).map(group => (
        <section
          key={group.category}
          data-connection-category={group.category}
          className="space-y-2 pt-1"
        >
          <h3 className="text-xs font-medium uppercase tracking-wide theme-text-muted">
            {t(`settingsPages.connections.categories.${group.category}`)}
          </h3>
          {group.connections.map(connection => (
            <div
              key={connectionKey(connection)}
              data-connection-id={connection.id}
              data-connection-kind={connection.kind}
              className={`rounded-lg border theme-border p-3 space-y-2 ${
                connection.status === 'active' ? '' : 'opacity-70'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium theme-text-primary">{connection.name}</span>
                    {/* The heading already names the category; only an app has an
                        owner left to say, and that is the whole of what the three
                        old kind labels were carrying. */}
                    {connection.owner && (
                      <Badge variant="outline" className="text-xs">
                        {t(`settingsPages.connections.owners.${connection.owner}`)}
                      </Badge>
                    )}
                    <Badge
                      variant={connection.status === 'active' ? 'default' : 'secondary'}
                      className={`text-xs ${STATUS_TINT[connection.status]}`}
                    >
                      {t(`settingsPages.connections.status.${connection.status}`)}
                    </Badge>
                  </div>
                  <div className="text-xs theme-text-muted">
                    {t('settingsPages.connections.columns.actsAs')}:{' '}
                    <span className="font-mono">
                      {connection.actsAs ?? t('settingsPages.connections.actsAsYou')}
                    </span>
                  </div>
                  {connection.kind === 'accessToken' && (
                    <div data-token-scope={tokenScopeKey(connection)} className="text-xs theme-text-muted">
                      {t(`settingsPages.connections.tokenScope.${tokenScopeKey(connection)}`)}
                    </div>
                  )}
                  {connection.scopes.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {connection.scopes.map(scope => (
                        <Badge key={scope} variant="secondary" className="text-caption2 font-mono">
                          {scope}
                        </Badge>
                      ))}
                    </div>
                  )}
                  <div className="text-xs theme-text-muted">
                    {t('settingsPages.connections.columns.created')} {formatDate(connection.createdAt, never)}
                    {' · '}
                    {t('settingsPages.connections.columns.lastUsed')} {formatDate(connection.lastUsedAt, never)}
                    {connection.expiresAt && (
                      <>
                        {' · '}
                        {t('settingsPages.connections.columns.expires')} {formatDate(connection.expiresAt, never)}
                      </>
                    )}
                  </div>
                  {(() => {
                    const review = reviews.get(connectionKey(connection))
                    if (!review) return null
                    return (
                      <div className="text-xs text-warning">
                        {t(`settingsPages.connections.review.${review.reason}`, { days: String(review.days) })}
                      </div>
                    )
                  })()}
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  {connection.kind === 'oauthClient' && connection.detail?.clientId && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => editPermissions(connection.detail!.clientId!)}
                    >
                      <ShieldPlus className="w-4 h-4 mr-1" />
                      {t('settingsPages.connections.permissions.edit')}
                    </Button>
                  )}
                  {connection.kind === 'oauthClient' && connection.detail?.clientId && connection.status === 'active' && (
                    <Button variant="ghost" size="sm" onClick={() => setRotateClient(connection)}>
                      <RefreshCw className="w-4 h-4 mr-1" />
                      {t('settingsPages.connections.rotate.action')}
                    </Button>
                  )}
                  {connection.kind === 'accessToken' && connection.revocable && connection.status === 'active' && (
                    <Button variant="ghost" size="sm" onClick={() => setRotateTarget(connection)}>
                      <RefreshCw className="w-4 h-4 mr-1" />
                      {t('settingsPages.connections.rotate.action')}
                    </Button>
                  )}
                  {connection.revocable && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger hover:text-danger hover:bg-danger-subtle"
                      onClick={() => setPending(connection)}
                    >
                      <ShieldOff className="w-4 h-4 mr-1" />
                      {t('settingsPages.connections.revoke')}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </section>
      ))}

      <OAuthScopeGroupDialog
        client={scopeClient}
        open={!!scopeClient}
        onOpenChange={open => !open && setScopeClient(null)}
        onUpdated={load}
      />

      <Dialog open={!!rotateTarget} onOpenChange={open => !open && !rotating && setRotateTarget(null)}>
        <DialogContent className="theme-bg-secondary theme-border">
          <DialogHeader>
            <DialogTitle>{t('settingsPages.connections.rotate.action')}</DialogTitle>
            <DialogDescription className="theme-text-muted">
              {rotateTarget && t('settingsPages.connections.rotate.confirm', { name: rotateTarget.name })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRotateTarget(null)} disabled={rotating}>
              {t('settingsPages.connections.cancel')}
            </Button>
            <Button onClick={rotate} disabled={rotating}>
              {rotating ? <Loader2 className="w-4 h-4 animate-spin" /> : t('settingsPages.connections.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <OAuthRotateSecretDialog
        open={!!rotateClient}
        onOpenChange={open => !open && setRotateClient(null)}
        onChoose={rotateClientSecret}
      />

      <Dialog
        open={!!rotated}
        onOpenChange={open => {
          if (!open) {
            setRotated(null)
            setCopiedField(null)
          }
        }}
      >
        <DialogContent className="theme-bg-secondary theme-border">
          <DialogHeader>
            <DialogTitle>
              {rotated?.kind === 'clientSecret'
                ? t('settingsPages.apiAccess.apps.rotate.title')
                : t('settingsPages.connections.rotate.newTokenTitle')}
            </DialogTitle>
            <DialogDescription className="theme-text-muted">
              {rotated?.kind === 'clientSecret'
                ? t('settingsPages.apiAccess.apps.saveCredentialsNow')
                : t('settingsPages.connections.rotate.newTokenDescription')}
            </DialogDescription>
          </DialogHeader>
          {rotated && (
            <CredentialField
              label={
                rotated.kind === 'clientSecret'
                  ? t('settingsPages.customAgents.credentials.clientSecret')
                  : t('settingsPages.connections.rotate.newTokenTitle')
              }
              value={rotated.value}
              field="rotated-token"
              copiedField={copiedField}
              onCopy={copyRotated}
              sensitive
            />
          )}
          <DialogFooter>
            <Button onClick={() => setRotated(null)}>{t('settingsPages.connections.rotate.done')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!pending} onOpenChange={open => !open && !revoking && setPending(null)}>
        <DialogContent className="theme-bg-secondary theme-border">
          <DialogHeader>
            <DialogTitle className="text-danger">
              {t('settingsPages.connections.revoke')}
            </DialogTitle>
            <DialogDescription className="theme-text-muted">
              {pending &&
                t(
                  pending.kind === 'customAgent'
                    ? 'settingsPages.connections.removeAgentConfirm'
                    : 'settingsPages.connections.revokeConfirm',
                  { name: pending.name }
                )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)} disabled={revoking}>
              {t('settingsPages.connections.cancel')}
            </Button>
            <Button variant="destructive" onClick={revoke} disabled={revoking}>
              {revoking ? <Loader2 className="w-4 h-4 animate-spin" /> : t('settingsPages.connections.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
