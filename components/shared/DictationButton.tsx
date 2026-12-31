"use client"

import dynamic from 'next/dynamic'
import { Loader2, Mic, Square } from 'lucide-react'
import type { useDictation } from '@/hooks/use-dictation'
import { useTranslations } from '@/lib/i18n/client'
import { loadWhenOnline } from '@/lib/load-when-online'

// Asked once per language at most, so the first load carries none of it.
const ConfirmDialog = dynamic(
  () => loadWhenOnline(() => import('@/components/ui/confirm-dialog')).then(module => module.ConfirmDialog),
  { loading: () => null },
)

/** The mic inside a text field, at its right edge: a plain glyph, and a red stop while listening (ADEV-1352). */
export function DictationButton({ dictation, disabled }: { dictation: ReturnType<typeof useDictation>; disabled?: boolean }) {
  const { t } = useTranslations()
  const { status, toggle, askingToDownload, download, cancelDownload } = dictation
  if (status === 'unavailable') return null
  const listening = status === 'listening'
  const preparing = status === 'preparing'
  const label = t(listening ? 'richTextInput.stopListening' : preparing ? 'richTextInput.preparingVoice' : 'richTextInput.commentByVoice')
  return (
    <>
      <button
        type="button"
        // Keep the caret in the field, so Enter still sends instead of pressing the mic again.
        onMouseDown={event => event.preventDefault()}
        onClick={toggle}
        disabled={disabled || preparing}
        title={label}
        aria-label={label}
        data-testid="dictation-button"
        className={`absolute right-0 bottom-0 z-10 h-9 w-9 flex items-center justify-center transition-colors ${
          listening ? 'text-danger hover:text-danger/80' : 'text-brand hover:text-brand-hover'
        }`}
      >
        {listening ? <Square className="w-4 h-4 fill-current" /> : preparing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Mic className="w-5 h-5" />}
      </button>
      {askingToDownload && (
        <ConfirmDialog
          open
          destructive={false}
          title={t('richTextInput.voiceDownloadTitle')}
          detail={t('richTextInput.voiceDownloadDetail')}
          confirmLabel={t('actions.download')}
          testId="dictation-download-confirm"
          onCancel={cancelDownload}
          onConfirm={() => void download()}
        />
      )}
    </>
  )
}
