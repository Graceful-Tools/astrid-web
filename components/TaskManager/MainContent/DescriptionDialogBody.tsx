"use client"

import { useTranslations } from "@/lib/i18n/client"
import React from "react"
import dynamic from "next/dynamic"
import { loadWhenOnline } from "@/lib/load-when-online"
import { unwrapList } from '@/lib/v1-response'
import { apiPut } from '@/lib/api'
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FileText, Eye, Bot, Check, Pencil } from "lucide-react"
import type { TaskList } from "@/types/task"

/*
 * The markdown renderer (marked + DOMPurify) is not first-load JS: the dialog is closed
 * on first paint. DescriptionDialog warms this chunk and the renderer after hydration, so
 * the first open renders at once.
 */
export const loadDescriptionMarkdown = () => import("./DescriptionMarkdown")
const DescriptionMarkdown = dynamic(() => loadWhenOnline(loadDescriptionMarkdown), { loading: () => null })

export interface DescriptionDialogBodyProps {
  open: boolean
  onClose: () => void
  mode: 'view' | 'edit'
  setMode: (mode: 'view' | 'edit') => void
  description: string
  setDescription: (value: string) => void
  /** The list the dialog is operating on (reactive — title + save target). */
  currentList: TaskList | undefined
  /** Whether the current user can edit this list's settings. */
  canEditSettings: boolean
  /** Hide the edit affordances when viewing a featured/public list. */
  isViewingFromFeatured: boolean
  /** Mirror the saved description into the parent's inline-edit buffer. */
  setTempListDescription: (value: string) => void
  /** Persist an updated list back to the parent after a successful save. */
  onListUpdate: (updatedList: TaskList) => Promise<void>
}

/**
 * The Agent Instructions dialog itself: Radix Dialog and its focus trap and scroll lock.
 * Loaded through next/dynamic by DescriptionDialog, which owns the state (ADEV-847), so
 * none of it is in the list route's first load.
 */
export default function DescriptionDialogBody({
  open, onClose, mode, setMode, description, setDescription,
  currentList, canEditSettings, isViewingFromFeatured, setTempListDescription, onListUpdate,
}: DescriptionDialogBodyProps) {
  const { t } = useTranslations()
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent className="theme-bg-primary theme-border sm:max-w-2xl max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="theme-text-primary flex items-center space-x-2">
            <FileText className="w-5 h-5" />
            <span>{t('lists.descriptionTitle')}</span>
            {currentList && (
              <span className="text-sm font-normal theme-text-muted">— {currentList.name}</span>
            )}
          </DialogTitle>
        </DialogHeader>

        {/* Mode toggle */}
        {currentList && canEditSettings && !isViewingFromFeatured && (
          <div className="flex items-center space-x-1">
            <button
              type="button"
              onClick={() => setMode('view')}
              className={`text-xs px-2.5 py-1 rounded ${mode === 'view' ? 'bg-brand text-brand-foreground' : 'theme-text-muted hover:theme-bg-hover'}`}
            >
              <Eye className="w-3 h-3 inline mr-1" />
              {t('lists.descriptionView')}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('edit')
                setDescription(currentList.description || '')
              }}
              className={`text-xs px-2.5 py-1 rounded ${mode === 'edit' ? 'bg-brand text-brand-foreground' : 'theme-text-muted hover:theme-bg-hover'}`}
            >
              <Pencil className="w-3 h-3 inline mr-1" />
              {t('actions.edit')}
            </button>
          </div>
        )}

        {/* Content */}
        <div className="flex-1 overflow-y-auto min-h-0">
          {mode === 'view' ? (
            <DescriptionMarkdown markdown={description || t('listSettings.admin.noInstructionsYet')} />
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-end">
                <span className="text-xs theme-text-muted">{t('listSettings.admin.charCount', { count: String(description.length) })}</span>
              </div>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t('lists.descriptionDialogPlaceholder')}
                className="w-full theme-comment-bg theme-border border theme-text-primary rounded-lg px-3 py-2 resize-vertical focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-transparent font-mono text-sm min-h-52"
                rows={12}
                autoFocus
              />
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-1 text-xs theme-text-muted">
                  <Bot className="w-3 h-3" />
                  <span>{t('lists.descriptionAgentHint')}</span>
                </div>
                <div className="flex items-center space-x-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setMode('view')}
                    className="text-xs theme-border theme-text-secondary hover:theme-bg-hover"
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={async () => {
                      // Save via the existing handler
                      setTempListDescription(description)
                      // Directly call the save
                      if (currentList && description !== (currentList.description || '')) {
                        try {
                          // apiPut, not fetch: queued and replayed offline
                          // rather than lost (task b8b21855).
                          const response = await apiPut(`/api/v1/lists/${currentList.id}`, {
                            ...currentList,
                            description: description.trim() || undefined
                          })
                          const updatedList = unwrapList<TaskList>(await response.json())
                          if (updatedList) onListUpdate(updatedList)
                        } catch (error) {
                          console.error('Error updating description:', error)
                        }
                      }
                      setMode('view')
                    }}
                    className="text-xs bg-brand hover:bg-brand-hover text-brand-foreground"
                  >
                    <Check className="w-4 h-4 mr-1" />
                    {t('actions.save')}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
