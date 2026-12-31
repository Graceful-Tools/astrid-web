"use client"

import React from "react"
import dynamic from "next/dynamic"
import { loadWhenOnline } from "@/lib/load-when-online"
import type { TaskList } from "@/types/task"

/*
 * Neither Radix Dialog nor the markdown renderer (marked + DOMPurify) is first-load JS:
 * the dialog is closed on first paint (ADEV-847; the renderer since 2026-11-13). Its body
 * mounts on the first open, and both chunks are warmed after hydration (the effect below),
 * so the first open renders at once.
 */
const loadDescriptionDialogBody = () => import("./DescriptionDialogBody")
const DescriptionDialogBody = dynamic(() => loadWhenOnline(loadDescriptionDialogBody), { loading: () => null })

/**
 * Imperative handle for opening the description dialog from the parent.
 */
export interface DescriptionDialogHandle {
  /** Open the dialog in view mode with the given description text. */
  open: (description: string) => void
}

interface DescriptionDialogProps {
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
 * View/Edit dialog for a list's Agent Instructions (description). Owns its own
 * open/mode/draft state and is opened imperatively via a ref. Extracted from
 * MainContent.tsx (Stage 21) with no behavior change; the dialog itself is
 * DescriptionDialogBody, loaded on demand (ADEV-847).
 */
export const DescriptionDialog = React.forwardRef<DescriptionDialogHandle, DescriptionDialogProps>(
  function DescriptionDialog(props, ref) {
    const [mounted, setMounted] = React.useState(false)
    const [showDescriptionDialog, setShowDescriptionDialog] = React.useState(false)
    const [descriptionDialogMode, setDescriptionDialogMode] = React.useState<'view' | 'edit'>('view')
    const [dialogDescription, setDialogDescription] = React.useState('')

    React.useEffect(() => {
      // Warm the dialog and renderer chunks so the first open draws at once. Not under
      // tests: a test that renders the whole TaskManager ends before this import resolves,
      // and vitest fails the run with EnvironmentTeardownError (deploy run 43478909512).
      // Next inlines NODE_ENV, so production builds keep the preload unconditionally.
      if (process.env.NODE_ENV === 'test') return
      void loadDescriptionDialogBody().then((m) => m.loadDescriptionMarkdown()).catch(() => { /* asked for again when it opens */ })
    }, [])

    React.useImperativeHandle(ref, () => ({
      open: (description: string) => {
        setDialogDescription(description)
        setDescriptionDialogMode('view')
        setShowDescriptionDialog(true)
        setMounted(true)
      },
    }), [])

    // Kept mounted after the first open, so closing still animates.
    if (!mounted) return null
    return (
      <DescriptionDialogBody
        {...props}
        open={showDescriptionDialog}
        onClose={() => {
          setShowDescriptionDialog(false)
          setDescriptionDialogMode('view')
        }}
        mode={descriptionDialogMode}
        setMode={setDescriptionDialogMode}
        description={dialogDescription}
        setDescription={setDialogDescription}
      />
    )
  }
)
