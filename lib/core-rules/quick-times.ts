/**
 * core's `rows::due_picks::TIME_OPTIONS` (ADEV-1188), pinned to the `dueDateOptions` answer by
 * tests/lib/picker-rows-adev-1188.test.ts. `dueDateOptions` is server-only (it needs the zone
 * table), so the browser carries these four. `key` is the web `time.*` string for core's
 * `picker.*` title.
 */
export const QUICK_TIMES = [
  { key: 'time.morning', coreKey: 'picker.morning', hour: 9 },
  { key: 'time.afternoon', coreKey: 'picker.afternoon', hour: 14 },
  { key: 'time.evening', coreKey: 'picker.evening', hour: 18 },
  { key: 'time.night', coreKey: 'picker.night', hour: 21 },
] as const
