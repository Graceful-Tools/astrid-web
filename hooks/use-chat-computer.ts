"use client"

import { useCallback, useEffect, useRef, useState } from 'react'
import { useFeatureFlags } from '@/contexts/feature-flag-context'
import { useSSESubscription } from '@/hooks/use-sse-subscription'
import { apiGet } from '@/lib/api'
import type { ChatComputerStatus } from '@/types/chat'

export type ChatComputerState = Pick<ChatComputerStatus['requests'][number], 'state' | 'agentName'>

/** "Offline" comes from the clock, so it has no event: re-read while something is open. */
const REFRESH_MS = 20_000
const EVENTS = ['chat_computer_updated'] as const

/**
 * What this person's own computer is doing with their messages here (ADEV-1284),
 * or null when nothing is open. One state for the conversation: working if any
 * message is being worked, else what the computer's own state is.
 *
 * `lastMessageId` re-reads when the conversation grows, so a missed event does
 * not leave a sent message without its status.
 */
export function useChatComputer(channelId: string | null, lastMessageId?: string): ChatComputerState | null {
  const enabled = useFeatureFlags().isEnabled('messages_own_computer') && !!channelId
  const [answer, setAnswer] = useState<{ channelId: string; requests: ChatComputerStatus['requests'] } | null>(null)
  const latest = useRef(0)

  const refresh = useCallback(async () => {
    if (!enabled || !channelId) return
    const request = ++latest.current
    try {
      const response = await apiGet(`/api/v1/chat/computer?channelId=${encodeURIComponent(channelId)}`)
      const status: ChatComputerStatus = await response.json()
      // Only the newest read counts: an older one would bring an answered message back.
      if (request === latest.current) setAnswer({ channelId, requests: status.requests })
    } catch {
      // Keep the last answer; the next event or refresh tries again.
    }
  }, [enabled, channelId])

  useEffect(() => {
    void refresh()
  }, [refresh, lastMessageId])

  useSSESubscription(
    EVENTS,
    event => {
      if (event.data?.channelId === channelId) void refresh()
    },
    { componentName: 'useChatComputer', enabled, onReconnection: () => void refresh() },
  )

  // An answer for the channel this panel showed before is not this one's.
  const requests = enabled && answer?.channelId === channelId ? answer.requests : []
  const isOpen = requests.length > 0
  useEffect(() => {
    if (!isOpen) return
    const timer = setInterval(() => void refresh(), REFRESH_MS)
    return () => clearInterval(timer)
  }, [isOpen, refresh])

  if (!isOpen) return null
  return requests.find(request => request.state === 'working') ?? requests[0]
}
