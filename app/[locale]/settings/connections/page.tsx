import { redirect } from "next/navigation"
import { agentsConnectionsRedirectTarget } from "@/lib/settings/agents-connections-redirect"

export const dynamic = 'force-dynamic'

// AI Agents and Connections are one page now (ADEV-413).
export default async function ConnectionsSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  redirect(agentsConnectionsRedirectTarget(await searchParams))
}
