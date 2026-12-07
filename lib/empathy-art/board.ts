/**
 * Which hi-fi empathy frame an empty board column shows on web (ADEV-144).
 *
 * Same deployment, so web reads the frame list directly instead of fetching the manifest that
 * native clients use (GET /api/v1/empathy-art). The rule is the shared one in ./rules.ts, so a
 * list shows the same metaphor on web, iOS and Mac on the same day.
 *
 * Returns null when there is no frame to show: a deployment that is not presenting Astrid's own
 * mascot (a partner's board must not show it; iOS gates the same way), or no list. Callers keep
 * the built-in character in that case. A custom column shows Astrid deciding (ADEV-604).
 */
import { ASTRID_ICON, BRAND } from '@/lib/brand/config'
import framesFile from './frames.json'
import type { EmpathyArtFrameRecord, EmpathyMarker, EmpathyMarkerBox } from './manifest'
import { empathyMetaphorFor, empathyStateForColumn } from './rules'

const PUBLIC_PATH = '/images/empathy-art'
const FRAMES = new Map((framesFile.frames as EmpathyArtFrameRecord[]).map(frame => [`${frame.metaphor}/${frame.state}`, frame]))
const SPRITE_FILES = new Map(framesFile.sprites.map(sprite => [sprite.name, sprite.file]))
const MARKER_SPRITES = framesFile.markerSprites as Record<EmpathyMarker, string[]>
export const EMPATHY_MARKER_BOX = framesFile.markerBox as EmpathyMarkerBox

/** A column's art: the frame with its marker painted in (`src`) and, when that marker moves, the
 * frame without it (`bareSrc`) and the marker's sprites, the first being the painted one. */
export interface EmpathyBoardArt {
  src: string
  marker?: { kind: EmpathyMarker; bareSrc: string; sprites: string[] }
}

export interface EmpathyBoardColumn {
  id: string
  /** What the board calls it; a column someone added is matched on this (ADEV-604). */
  name?: string
  kind: 'inbox' | 'status' | 'done'
}

export function empathyBoardArt(
  listId: string | null | undefined,
  column: EmpathyBoardColumn,
  at: Date,
  brandIcon: string = BRAND.icon,
): EmpathyBoardArt | null {
  if (!listId || brandIcon !== ASTRID_ICON) return null
  // A status column's id is its role (ready/doing/waiting). One someone added is deciding when its
  // name reads as testing or experimenting, and has no art otherwise.
  const state = empathyStateForColumn({
    completed: column.kind === 'done',
    statusRole: column.kind === 'inbox' || column.kind === 'done' ? null : column.id,
    name: column.name,
  })
  if (!state) return null
  const frame = FRAMES.get(`${empathyMetaphorFor(listId, at)}/${state}`)
  if (!frame) return null
  const src = `${PUBLIC_PATH}/${frame.file}`
  const sprites = frame.marker ? MARKER_SPRITES[frame.marker]?.map(name => SPRITE_FILES.get(name)) : undefined
  if (!frame.marker || !frame.bare || !sprites?.length || sprites.some(file => !file)) return { src }
  return {
    src,
    marker: { kind: frame.marker, bareSrc: `${PUBLIC_PATH}/${frame.bare.file}`, sprites: sprites.map(file => `${PUBLIC_PATH}/${file}`) },
  }
}

/** The frame with its marker painted in, as a still picture. */
export function empathyFrameSrc(
  listId: string | null | undefined,
  column: EmpathyBoardColumn,
  at: Date,
  brandIcon: string = BRAND.icon,
): string | null {
  return empathyBoardArt(listId, column, at, brandIcon)?.src ?? null
}
