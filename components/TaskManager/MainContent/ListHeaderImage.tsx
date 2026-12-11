"use client"

import { getListImageUrl, getConsistentDefaultImage } from "@/lib/default-images"
import type { TaskList } from "@/types/task"

/**
 * The list header's picture, one leading control square, in the column the rows draw their
 * checkboxes in (DS39, ADEV-842 L12; it was 64 px and pushed the title 144 px in).
 */
export function ListHeaderImage({ list, onPick }: { list: TaskList; onPick?: () => void }) {
  return (
    <img
      src={getListImageUrl(list)}
      alt={list.name}
      className={`list-header-picture ${onPick ? 'cursor-pointer hover:opacity-80 transition-opacity' : ''}`}
      onClick={onPick}
      title={onPick ? "Click to change image" : list.name}
      onError={(e) => {
        // Fallback to consistent default image on error
        const target = e.currentTarget as HTMLImageElement
        const fallbackImage = getConsistentDefaultImage(list.id).filename
        if (target.src !== fallbackImage) {
          target.src = fallbackImage
        }
      }}
    />
  )
}
