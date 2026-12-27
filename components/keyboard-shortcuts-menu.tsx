"use client"

import React from "react"
import { useTranslations } from "@/lib/i18n/client"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Keyboard, X } from "lucide-react"
import { KEYBOARD_SHORTCUTS } from "@/hooks/useKeyboardShortcuts"
import { KEYBOARD_SHORTCUT_DESCRIPTION_KEYS } from "@/lib/keyboard-shortcut-descriptions"
import { useClickOutside } from "@/hooks/shared/useClickOutside"

interface KeyboardShortcutsMenuProps {
  isOpen: boolean
  onClose: () => void
}

export function KeyboardShortcutsMenu({ isOpen, onClose }: KeyboardShortcutsMenuProps) {
  const { t } = useTranslations()
  // Escape and a press outside the card are heard on the document (AWTD-1600).
  // The menu opens from `?` with focus left on the page, so a keydown handler
  // on the overlay itself never received Escape.
  const cardRef = React.useRef<HTMLDivElement>(null)
  useClickOutside(cardRef, { onClickOutside: onClose, enabled: isOpen })
  const groupedShortcuts = React.useMemo(() => {
    const groups = {
      navigation: [] as (typeof KEYBOARD_SHORTCUTS)[number][],
      taskActions: [] as (typeof KEYBOARD_SHORTCUTS)[number][],
      taskEditing: [] as (typeof KEYBOARD_SHORTCUTS)[number][],
      priorities: [] as (typeof KEYBOARD_SHORTCUTS)[number][],
      ui: [] as (typeof KEYBOARD_SHORTCUTS)[number][],
    }

    KEYBOARD_SHORTCUTS.forEach(shortcut => {
      if (['k', 'j', 'o', 'l', 'd'].includes(shortcut.key)) {
        groups.navigation.push(shortcut)
      } else if (['n', 'x', 'Delete', 'Backspace', '←', '→', 'p', 'v'].includes(shortcut.key)) {
        groups.taskActions.push(shortcut)
      } else if (['i', 't', 's', 'c', 'e'].includes(shortcut.key)) {
        groups.taskEditing.push(shortcut)
      } else if (['0', '1', '2', '3'].includes(shortcut.key)) {
        groups.priorities.push(shortcut)
      } else {
        groups.ui.push(shortcut)
      }
    })

    return groups
  }, [])

  const formatKey = (key: string) => {
    switch (key) {
      case 'ArrowLeft':
      case '←':
        return '←'
      case 'ArrowRight':
      case '→':
        return '→'
      case 'Delete':
        return 'Del'
      case 'Backspace':
        return '⌫'
      default:
        return key
    }
  }

  const ShortcutGroup = ({ title, shortcuts }: { title: string; shortcuts: (typeof KEYBOARD_SHORTCUTS)[number][] }) => (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-theme-secondary uppercase tracking-wide">
        {title}
      </h3>
      <div className="space-y-1">
        {shortcuts.map((shortcut, index) => (
          <div key={`${shortcut.key}-${index}`} className="flex items-center justify-between py-1">
            <span className="text-sm text-theme-muted">
              {t(KEYBOARD_SHORTCUT_DESCRIPTION_KEYS[shortcut.key])}
            </span>
            <kbd className="px-2 py-1 text-xs font-mono bg-theme-tertiary text-theme-primary rounded border">
              {formatKey(shortcut.key)}
            </kbd>
          </div>
        ))}
      </div>
    </div>
  )

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      tabIndex={-1}
    >
      <Card
        ref={cardRef}
        className="theme-bg-primary theme-border w-full max-w-4xl mx-4 max-h-[80vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-6">
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center space-x-2">
              <Keyboard className="w-5 h-5" />
              <h2 className="text-xl font-semibold">{t('keyboardShortcuts.title')}</h2>
            </div>
            <Button variant="outline" onClick={onClose} size="sm" aria-label={t('keyboardShortcuts.close')}>
              <X className="w-4 h-4" />
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <ShortcutGroup title={t('keyboardShortcuts.groups.navigation')} shortcuts={groupedShortcuts.navigation} />
            <ShortcutGroup title={t('keyboardShortcuts.groups.taskActions')} shortcuts={groupedShortcuts.taskActions} />
            <ShortcutGroup title={t('keyboardShortcuts.groups.taskEditing')} shortcuts={groupedShortcuts.taskEditing} />
            <ShortcutGroup title={t('keyboardShortcuts.groups.priority')} shortcuts={groupedShortcuts.priorities} />
          </div>

          <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-6">
            <ShortcutGroup title={t('keyboardShortcuts.groups.interface')} shortcuts={groupedShortcuts.ui} />
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-theme-secondary uppercase tracking-wide">
                {t('keyboardShortcuts.groups.chat')}
              </h3>
              <p className="text-xs text-theme-muted mb-2">
                {t('keyboardShortcuts.chatHint')}
              </p>
              <div className="space-y-1">
                {[
                  { key: '@', desc: t('keyboardShortcuts.chat.mention') },
                  { key: '#', desc: t('keyboardShortcuts.chat.referenceList') },
                  { key: '!', desc: t('keyboardShortcuts.chat.referenceTask') },
                  { key: 'Tab', desc: t('keyboardShortcuts.chat.selectSuggestion') },
                  { key: '↑ ↓', desc: t('keyboardShortcuts.chat.navigateSuggestions') },
                  { key: 'Esc', desc: t('keyboardShortcuts.chat.dismissSuggestions') },
                ].map(({ key, desc }) => (
                  <div key={key} className="flex items-center justify-between py-1">
                    <span className="text-sm text-theme-muted">{desc}</span>
                    <kbd className="px-2 py-1 text-xs font-mono bg-theme-tertiary text-theme-primary rounded border">
                      {key}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </Card>
    </div>
  )
}

export default KeyboardShortcutsMenu