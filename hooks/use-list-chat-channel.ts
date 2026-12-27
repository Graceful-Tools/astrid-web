"use client"

import { useCallback, useState, useEffect, useRef } from 'react'

interface UseListChatChannelProps {
  listId: string | null
  virtualListType?: string | null
  userId?: string
  enabled?: boolean
}

/** `failed` is a request that went wrong, which the panel says; a refusal is `available: false`. */
export type ListChatChannelState = 'loading' | 'failed' | 'ready'

interface UseListChatChannelReturn {
  channelId: string | null
  state: ListChatChannelState
  /** This list has messages for this person (ADEV-1341). False when not `enabled`, or refused (403, 404). */
  available: boolean
  /** Ask again after a failure (ADEV-1343). */
  retry: () => void
}

const VIRTUAL_LISTS = ['my-tasks', 'today', 'not-in-list', 'public', 'assigned']

/**
 * Resolves a listId or virtual list type to a chat channelId.
 * Calls POST /api/chat/channels to get-or-create the channel.
 */
export function useListChatChannel({
  listId,
  virtualListType,
  userId,
  enabled = true,
}: UseListChatChannelProps): UseListChatChannelReturn {
  const [channelId, setChannelId] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  // Kept by key, so a refusal never hides the messages of the list opened next.
  const [refusedKey, setRefusedKey] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(n => n + 1), [])
  const lastKeyRef = useRef<string | null>(null)

  const isVirtual = Boolean(virtualListType && userId)
  // The channel this selection has (My Tasks and the like have the person's own); null when it has none.
  let key: string | null = null
  if (isVirtual) key = `virtual-chat:${userId}:${virtualListType}`
  else if (listId && !VIRTUAL_LISTS.includes(listId)) key = `list:${listId}`

  useEffect(() => {
    if (!enabled) {
      setChannelId(null)
      setFailed(false)
      setIsLoading(false)
      lastKeyRef.current = null
      return
    }

    if (!key) {
      setChannelId(null)
      setFailed(false)
      setIsLoading(false)
      lastKeyRef.current = null
      return
    }
    const body = isVirtual ? { virtualKey: key } : { listId }

    // Skip if we already resolved this key
    if (lastKeyRef.current === key && channelId) return
    lastKeyRef.current = key

    const resolve = async () => {
      setIsLoading(true)
      setFailed(false)
      try {
        const res = await fetch('/api/v1/chat/channels', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(body),
        })
        // Another list was opened meanwhile: this answer is not about it.
        if (lastKeyRef.current !== key) return
        if (!res.ok) {
          if (res.status === 403 || res.status === 404) {
            setChannelId(null)
            setRefusedKey(key)
            return
          }
          throw new Error(`Failed to resolve channel: ${res.status}`)
        }
        const data = await res.json()
        if (lastKeyRef.current !== key) return
        setChannelId(data.channel.id)
        setRefusedKey(null)
      } catch (err) {
        if (lastKeyRef.current !== key) return
        console.error('[useListChatChannel] Error:', err)
        setFailed(true)
        setChannelId(null)
      } finally {
        if (lastKeyRef.current === key) setIsLoading(false)
      }
    }

    resolve()
  }, [key, isVirtual, listId, enabled, channelId, attempt])

  return {
    channelId,
    state: isLoading ? 'loading' : failed ? 'failed' : 'ready',
    available: enabled && key !== null && key !== refusedKey,
    retry,
  }
}
