'use client'

/**
 * Which builds the events came from, and what is still an unknown interface (ADEV-936).
 *
 * Two cards for the admin analytics page:
 * - **App versions:** each interface's share of users on its newest build (the upgrade rate), then
 *   events and users per build. Events before ADEV-936 carry no build and read as "not recorded".
 * - **Unknown interface:** the agents behind the events still counted as unknown, so each can be
 *   named and given an interface until the column reads zero.
 */

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export interface AppVersionRowView {
  platform: string
  appVersion: string | null
  events: number
  users: number
}

export interface PlatformVersionSummaryView {
  platform: string
  latestVersion: string | null
  users: number
  usersWithVersion: number
  latestShare: number | null
}

export interface EventsByVersionView {
  rows: AppVersionRowView[]
  platforms: PlatformVersionSummaryView[]
}

const NOT_RECORDED = 'not recorded'

function percent(share: number | null): string {
  return share === null ? '—' : `${Math.round(share * 100)}%`
}

export function AppVersionsCard({
  data,
  platformLabel,
}: {
  data: EventsByVersionView | undefined
  platformLabel: (platform: string) => string
}) {
  return (
    <Card className="mb-8">
      <CardHeader>
        <CardTitle>App Versions</CardTitle>
        <CardDescription>
          Users and events per build over the selected period. &ldquo;On newest build&rdquo; is the
          share of an interface&rsquo;s users, among those whose client states a build, whose newest
          build is the newest seen. Events from before builds were recorded read as {NOT_RECORDED}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!data || data.rows.length === 0 ? (
          <div className="text-sm text-muted-foreground">No events recorded in this period</div>
        ) : (
          <div className="space-y-6">
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="app-version-upgrade-table">
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-2 px-2 font-medium">Interface</th>
                    <th className="text-left py-2 px-2 font-medium">Newest build</th>
                    <th className="text-right py-2 px-2 font-medium">On newest build</th>
                    <th className="text-right py-2 px-2 font-medium">Users stating a build</th>
                    <th className="text-right py-2 px-2 font-medium">Users</th>
                  </tr>
                </thead>
                <tbody>
                  {data.platforms.map((p) => (
                    <tr key={p.platform} className="border-b">
                      <td className="py-2 px-2 whitespace-nowrap">{platformLabel(p.platform)}</td>
                      <td className="py-2 px-2 font-mono text-xs">{p.latestVersion ?? '—'}</td>
                      <td className="text-right py-2 px-2 tabular-nums">{percent(p.latestShare)}</td>
                      <td className="text-right py-2 px-2 tabular-nums">{p.usersWithVersion.toLocaleString()}</td>
                      <td className="text-right py-2 px-2 tabular-nums">{p.users.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="app-version-table">
                  <thead>
                    <tr className="border-b">
                      <th className="text-left py-2 px-2 font-medium">Interface</th>
                      <th className="text-left py-2 px-2 font-medium">Build</th>
                      <th className="text-right py-2 px-2 font-medium">Users</th>
                      <th className="text-right py-2 px-2 font-medium">Events</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={`${r.platform}:${r.appVersion ?? ''}`} className="border-b">
                        <td className="py-2 px-2 whitespace-nowrap">{platformLabel(r.platform)}</td>
                        <td className="py-2 px-2 font-mono text-xs">
                          {r.appVersion ?? <span className="text-muted-foreground">{NOT_RECORDED}</span>}
                        </td>
                        <td className="text-right py-2 px-2 tabular-nums">{r.users.toLocaleString()}</td>
                        <td className="text-right py-2 px-2 tabular-nums">{r.events.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function UnknownAgentsCard({ agents }: { agents: Array<{ userAgent: string; events: number }> | undefined }) {
  if (!agents || agents.length === 0) return null
  return (
    <Card className="mb-8">
      <CardHeader>
        <CardTitle>Unknown Interface</CardTitle>
        <CardDescription>
          The user agents behind the latest events still counted as an unknown interface, most
          frequent first. Each one is a client to identify. Events from before agents were recorded
          read as {NOT_RECORDED}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="unknown-agents-table">
            <thead>
              <tr className="border-b">
                <th className="text-left py-2 px-2 font-medium">User agent</th>
                <th className="text-right py-2 px-2 font-medium">Events</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => (
                <tr key={a.userAgent} className="border-b">
                  <td className="py-2 px-2 font-mono text-xs break-all">{a.userAgent}</td>
                  <td className="text-right py-2 px-2 tabular-nums">{a.events.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  )
}
