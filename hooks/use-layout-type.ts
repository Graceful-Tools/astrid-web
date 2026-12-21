"use client"

/**
 * Which column layout the viewport is showing. Lived in
 * enhanced-task-creation.tsx until task f699462a retired that component; it is
 * a viewport concern rather than an add-task one, so it moved here instead of
 * following the input into components/quick-add.tsx.
 *
 * The thresholds are core's size class (ADEV-1021), the same as lib/layout-detection.
 */

import { useEffect, useState } from 'react'
import { sizeClassForWidth, type SizeClass } from '@/lib/design/layout-tokens'
import type { LayoutType } from '@/lib/quick-add'

const COLUMNS_BY_SIZE_CLASS: Record<SizeClass, LayoutType> = {
  compact: '1-column',
  regular: '2-column',
  wide: '3-column',
}

export function useLayoutType(): LayoutType {
  const [layoutType, setLayoutType] = useState<LayoutType>('1-column')

  useEffect(() => {
    const updateLayoutType = () => {
      setLayoutType(COLUMNS_BY_SIZE_CLASS[sizeClassForWidth(window.innerWidth)])
    }

    updateLayoutType()
    window.addEventListener('resize', updateLayoutType)
    return () => window.removeEventListener('resize', updateLayoutType)
  }, [])

  return layoutType
}
