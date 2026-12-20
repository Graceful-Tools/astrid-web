/**
 * The header of a list, a system list, a saved view, a project and a board (ADEV-952, web half of
 * ADEV-945): which controls it shows, in what order, and what each opens.
 *
 * astrid-core decides it — the door's `surfaceHeader` — shared with iOS and the Mac. The browser
 * door installs itself here once it has loaded (lib/core-rules/browser-board.ts, lazy, so this
 * file imports no door). The table below answers until then, on the server and in the first client
 * render alike, and whenever the core cannot answer; tests/lib/core-rules-surface-header-adev-952.test.ts
 * replays core's fixture through both, so they cannot drift.
 *
 * The funnel is the viewer's own sort and filters on EVERY surface: a system list's funnel opens
 * `sortAndFilters`, not settings.
 */

export type SurfaceHeaderSurface = 'list' | 'systemList' | 'savedView' | 'project'
export type SurfaceHeaderControlId = 'sidebarToggle' | 'title' | 'copy' | 'viewSwitch' | 'fullScreen' | 'funnel' | 'gear'
export type SurfaceHeaderOpens = 'sidebar' | 'copyList' | 'view' | 'fullScreen' | 'sortAndFilters' | 'listSettings' | 'projectSettings'

export interface SurfaceHeaderInput {
  surface: SurfaceHeaderSurface
  view?: 'list' | 'board'
  width?: 'compact' | 'regular'
  canManage?: boolean
  /** A role on a public list without administering it. */
  member?: boolean
  public?: boolean
  featured?: boolean
  sidebarCollapsed?: boolean
  chatPaneHidden?: boolean
  hasBoard?: boolean
  /** A project's settings are offered (Project Mode on). Core's default is true. */
  projectModeOffered?: boolean
}

export interface SurfaceHeaderControl {
  id: SurfaceHeaderControlId
  opens?: SurfaceHeaderOpens
}

type RunJson = (request: string) => string

/** The fail-safe: what core answers, kept here for when it cannot be asked. */
export function surfaceHeaderFallback(input: SurfaceHeaderInput): SurfaceHeaderControl[] {
  const { surface } = input
  const list = surface === 'list'
  const project = surface === 'project'
  const passerBy = Boolean(input.public && !input.canManage && !input.member)
  const readOnly = Boolean(input.featured || passerBy)
  const control = (id: SurfaceHeaderControlId, opens?: SurfaceHeaderOpens): SurfaceHeaderControl => (opens ? { id, opens } : { id })
  const switches = project
    || (list && !input.featured && Boolean(input.hasBoard || input.chatPaneHidden))
    || (surface === 'systemList' && Boolean(input.chatPaneHidden))
  const fullScreenBoard = project || (list && !input.featured && Boolean(input.hasBoard) && !input.chatPaneHidden)
  return [
    (input.width === 'compact' || input.sidebarCollapsed) && control('sidebarToggle', 'sidebar'),
    control('title'),
    list && input.featured && control('copy', 'copyList'),
    switches && control('viewSwitch', 'view'),
    input.view === 'board' && input.width !== 'compact' && fullScreenBoard && control('fullScreen', 'fullScreen'),
    !list && !(project && readOnly) && control('funnel', 'sortAndFilters'),
    list && !readOnly && control('gear', 'listSettings'),
    project && !readOnly && input.projectModeOffered !== false && control('gear', 'projectSettings'),
  ].filter((entry): entry is SurfaceHeaderControl => Boolean(entry))
}

let door: RunJson | null = null

/** Ask `runJson` (the loaded browser door) from now on; null goes back to the table. */
export function setSurfaceHeaderCore(runJson: RunJson | null): void {
  door = runJson
}

function askCore(input: SurfaceHeaderInput): SurfaceHeaderControl[] | undefined {
  if (!door) return undefined
  try {
    const reply = JSON.parse(door(JSON.stringify({ kind: 'surfaceHeader', ...input }))) as { ok?: boolean; value?: SurfaceHeaderControl[] }
    return reply.ok === true && Array.isArray(reply.value) ? reply.value : undefined
  } catch {
    return undefined
  }
}

/** The header's controls, in order. */
export function surfaceHeaderControls(input: SurfaceHeaderInput): SurfaceHeaderControl[] {
  return askCore(input) ?? surfaceHeaderFallback(input)
}

/** Does the header show this control? */
export const surfaceHeaderShows = (input: SurfaceHeaderInput, id: SurfaceHeaderControlId) =>
  surfaceHeaderControls(input).some(control => control.id === id)
