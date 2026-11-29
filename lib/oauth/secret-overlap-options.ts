/**
 * The overlap choices offered when rotating a client secret (ADEV-439): how long
 * the replaced secret keeps working. The server owns the limits
 * (`MAX_SECRET_OVERLAP_HOURS`); this is only what the picker offers.
 */

export const SECRET_OVERLAP_OPTIONS = [
  { key: 'now', hours: 0 },
  { key: 'hour', hours: 1 },
  { key: 'day', hours: 24 },
] as const

export type SecretOverlapKey = (typeof SECRET_OVERLAP_OPTIONS)[number]['key']

/** The request body a rotate call sends for the chosen overlap. */
export function rotateRequestBody(overlapHours: number): string {
  return JSON.stringify({ overlapHours })
}
