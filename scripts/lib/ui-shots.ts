/**
 * Plan for `npm run ui:shots` (ADEV-983): which screenshots a visible change owes its task.
 *
 * One shot per route, at phone, iPad and desktop widths, with the sidebar open and collapsed.
 * Pure, so the tests can pin the matrix without a browser.
 */

export const SIDEBAR_COLLAPSED_KEY = 'astrid.sidebarCollapsed'

export const SHOT_WIDTHS = {
  phone: { width: 390, height: 844 },
  ipad: { width: 1024, height: 768 },
  desktop: { width: 1440, height: 900 },
} as const

export type ShotWidth = keyof typeof SHOT_WIDTHS
export type ShotSidebar = 'open' | 'collapsed'

export interface UiShotsArgs {
  routes: string[]
  task?: string
  caption?: string
  mailbox: string
  baseUrl: string
  outDir: string
  widths: ShotWidth[]
  sidebars: ShotSidebar[]
}

export interface Shot {
  route: string
  width: ShotWidth
  sidebar: ShotSidebar
  file: string
}

const USAGE =
  'Usage: npm run ui:shots -- <route>... [--task <id>] [--caption "..."] [--agent <mailbox>] [--base-url <url>] [--out <dir>] [--widths phone,ipad,desktop] [--sidebar open|collapsed|both]'

export function parseUiShotsArgs(argv: string[]): UiShotsArgs {
  const args: UiShotsArgs = {
    routes: [],
    mailbox: 'claude',
    baseUrl: 'http://localhost:3000',
    outDir: '.agent-output/ui-shots',
    widths: Object.keys(SHOT_WIDTHS) as ShotWidth[],
    sidebars: ['open', 'collapsed'],
  }
  const value = (flag: string, i: number) => {
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value. ${USAGE}`)
    return next
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined]
    const take = () => inline ?? value(flag, i++)
    if (flag === '--task') args.task = take()
    else if (flag === '--caption') args.caption = take()
    else if (flag === '--agent') args.mailbox = take()
    else if (flag === '--base-url') args.baseUrl = take().replace(/\/$/, '')
    else if (flag === '--out') args.outDir = take()
    else if (flag === '--widths') {
      const names = take().split(',').map(s => s.trim())
      const bad = names.find(n => !(n in SHOT_WIDTHS))
      if (bad) throw new Error(`Unknown width "${bad}". ${USAGE}`)
      args.widths = names as ShotWidth[]
    } else if (flag === '--sidebar') {
      const mode = take()
      if (mode !== 'open' && mode !== 'collapsed' && mode !== 'both') throw new Error(`--sidebar is open, collapsed or both. ${USAGE}`)
      args.sidebars = mode === 'both' ? ['open', 'collapsed'] : [mode]
    } else if (flag.startsWith('--')) throw new Error(`Unknown flag ${flag}. ${USAGE}`)
    else if (!arg.startsWith('/')) throw new Error(`Route "${arg}" must start with "/". ${USAGE}`)
    else args.routes.push(arg)
  }
  if (args.routes.length === 0) throw new Error(USAGE)
  return args
}

export function slugForRoute(route: string): string {
  const slug = route.replace(/[?#].*$/, '').replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '')
  return slug || 'home'
}

/** Every shot owed, in a stable order. Phones keep their sidebar in a drawer, so only "open" is taken there when both are asked. */
export function planShots(args: Pick<UiShotsArgs, 'routes' | 'widths' | 'sidebars'>): Shot[] {
  const shots: Shot[] = []
  for (const route of args.routes) {
    for (const width of args.widths) {
      for (const sidebar of args.sidebars) {
        if (width === 'phone' && sidebar === 'collapsed' && args.sidebars.includes('open')) continue
        shots.push({ route, width, sidebar, file: `${slugForRoute(route)}-${width}-sidebar-${sidebar}.png` })
      }
    }
  }
  return shots
}
