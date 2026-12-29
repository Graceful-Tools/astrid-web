"use client"

/**
 * One provider's key, inline: the whole of "Astrid runs it" (ADEV-416). Used on
 * an agent's Manage panel, in the Connect an agent flow, and in the Add flow
 * under "Astrid can access", so a key is entered the same way wherever it is
 * asked for.
 */

import { useState } from 'react'
import { Eye, EyeOff, Loader2, TestTube, Trash2 } from 'lucide-react'
import { Github } from '@/components/ui/brand-icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { fillMessage } from '@/components/shared/RichMessage'
import { toast } from '@/hooks/use-toast'
import { apiCall, apiGet, apiPost, apiPut } from '@/lib/api'
import { useTranslations } from '@/lib/i18n/client'

export interface KeyStatus {
  hasKey: boolean
  isValid?: boolean
}

export interface ProviderKeyTarget {
  /** The `ai-credentials` service id the key is stored under. */
  service: string
  label: string
  keyPlaceholder?: string
  keyDocsUrl?: string
  /** Copilot authenticates with GitHub OAuth, not a pasted key. */
  oauth?: boolean
}

export function ProviderKeyEditor({
  row,
  status,
  copilotConnected,
  onChanged,
  onRemoved,
}: {
  row: ProviderKeyTarget
  status: KeyStatus | undefined
  copilotConnected: boolean
  onChanged: () => void
  /** The key was deleted. */
  onRemoved: () => void
}) {
  const { t } = useTranslations()
  const [key, setKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [busy, setBusy] = useState<'save' | 'test' | 'delete' | null>(null)

  if (row.oauth) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm theme-text-muted">
          {copilotConnected
            ? t('settingsPages.aiAgents.hub.copilotConnected')
            : t('settingsPages.aiAgents.hub.copilotAuthorize')}
        </p>
        {copilotConnected ? (
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                await apiCall('/api/v1/integrations/copilot/status', { method: 'DELETE' })
                toast.success(t('settingsPages.aiAgents.hub.copilotDisconnected'))
                onChanged()
              } catch {
                toast.error(t('settingsPages.aiAgents.hub.copilotDisconnectFailed'))
              }
            }}
          >
            {t('settingsPages.connections.github.disconnect')}
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={async () => {
              try {
                const response = await apiGet('/api/v1/integrations/copilot/authorize')
                const data = await response.json()
                if (!response.ok || !data.url) throw new Error(data.error || t('settingsPages.aiAgents.hub.copilotAuthStartFailed'))
                window.location.assign(data.url)
              } catch (error) {
                toast.error(error instanceof Error ? error.message : t('settingsPages.aiAgents.hub.copilotConnectFailed'))
              }
            }}
          >
            <Github className="w-4 h-4 mr-1.5" />
            {t('settingsPages.connections.github.connectCopilot')}
          </Button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-56">
          <Input
            type={showKey ? 'text' : 'password'}
            value={key}
            onChange={e => setKey(e.target.value)}
            placeholder={status?.hasKey ? t('settingsPages.aiAgents.hub.keySavedPlaceholder') : row.keyPlaceholder}
            className="pr-9 theme-bg-tertiary theme-border theme-text-primary"
          />
          <button
            type="button"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 theme-text-muted"
            onClick={() => setShowKey(v => !v)}
          >
            {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
        <Button
          size="sm"
          disabled={!key.trim() || busy !== null}
          onClick={async () => {
            setBusy('save')
            try {
              await apiPut('/api/v1/users/me/ai-credentials', {
                serviceId: row.service,
                apiKey: key.trim(),
              })
              setKey('')
              toast.success(t('settingsPages.aiAgents.hub.keySaved', { agent: row.label }))
              onChanged()
            } catch {
              toast.error(t('settingsPages.aiAgents.hub.keySaveFailed'))
            } finally {
              setBusy(null)
            }
          }}
        >
          {busy === 'save' ? <Loader2 className="w-4 h-4 animate-spin" /> : t('actions.save')}
        </Button>
        {status?.hasKey && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={async () => {
                setBusy('test')
                try {
                  const response = await apiPost('/api/v1/users/me/ai-credentials/test', {
                    serviceId: row.service,
                  })
                  const result = await response.json()
                  if (result.success) toast.success(t('settingsPages.aiAgents.hub.keyValid', { agent: row.label }))
                  else toast.error(fillMessage(t('settingsPages.aiAgents.hub.keyTestFailed'), { error: String(result.error) }))
                  onChanged()
                } catch {
                  toast.error(t('settingsPages.aiAgents.hub.keyTestError'))
                } finally {
                  setBusy(null)
                }
              }}
            >
              <TestTube className="w-4 h-4 mr-1" />
              {t('settingsPages.aiAgents.hub.testKey')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={async () => {
                setBusy('delete')
                try {
                  await apiCall('/api/v1/users/me/ai-credentials', {
                    method: 'DELETE',
                    body: JSON.stringify({ serviceId: row.service }),
                  })
                  toast.success(t('settingsPages.aiAgents.hub.keyRemoved', { agent: row.label }))
                  onRemoved()
                } catch {
                  toast.error(t('settingsPages.aiAgents.hub.keyRemoveFailed'))
                } finally {
                  setBusy(null)
                }
              }}
            >
              <Trash2 className="w-4 h-4" />
            </Button>
          </>
        )}
      </div>
      <p className="text-xs theme-text-muted">
        {t('settingsPages.aiAgents.hub.keyEncrypted')}{' '}
        {row.keyDocsUrl && (
          <a href={row.keyDocsUrl} target="_blank" rel="noreferrer" className="text-brand hover:underline">
            {t('settingsPages.aiAgents.hub.getKey')}
          </a>
        )}
      </p>
    </div>
  )
}
