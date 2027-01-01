"use client"

import { getSession } from "next-auth/react"
import { CLIENT_ID_QUERY_PARAM, browserClientId } from '@/lib/realtime/client-id'
import { safeEventParse } from "./safe-parse"
import { liveConnection, liveResume } from '@/lib/realtime/idle-policy'
import { createLogger } from '@/lib/logger'

const log = createLogger('sse-manager')


export interface SSEEvent {
  type: string
  timestamp: string
  data?: any
}

export interface SSESubscription {
  id: string
  eventTypes: string[]
  callback: (event: SSEEvent) => void
  component?: string // For debugging
}

/** What came before a reconnection. */
export interface ConnectionGap {
  /** The server's own refresh: back in a moment, and what was missed is replayed. */
  planned: boolean
}

/** Any of these means somebody is using the page. */
const USE_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll', 'focus'] as const

const secsSince = (ms: number) => Math.max(0, Math.floor((Date.now() - ms) / 1000))

/**
 * Centralized SSE Manager - Singleton pattern
 * Manages single SSE connection and routes events to all subscribers
 */
class SSEManagerClass {
  private eventSource: EventSource | null = null
  private subscriptions = new Map<string, SSESubscription>()
  private isConnected = false
  private isConnecting = false
  private reconnectTimeout: NodeJS.Timeout | null = null
  private heartbeatTimeout: NodeJS.Timeout | null = null
  private connectionAttempts = 0
  private lastEventTime = Date.now()

  /** The last ping, on the server's clock and on this one: what a reconnection asks from. */
  private lastPing: { sentAt: number; heardAt: number } | null = null

  // Nobody is using the page, so its connection is closed (ADEV-1428, lib/realtime/idle-policy.ts).
  private isAtRest = false
  private isHidden = false
  private shownOrHiddenAt = Date.now()
  private lastUsedAt: number | null = null
  private restTimeout: NodeJS.Timeout | null = null

  // Connection state change listeners
  private connectionListeners = new Set<(connected: boolean) => void>()

  // Reconnection listeners - called when connection is re-established after disconnect
  private reconnectionListeners = new Set<(gap: ConnectionGap) => void>()

  // Track previous connection state to detect reconnections
  private wasDisconnected = false
  private isPlannedGap = false

  // Flag to indicate we're in a graceful reconnect (don't count as error)
  private isGracefulReconnect = false

  constructor() {
    if (typeof window !== 'undefined') {
      // Handle page visibility for reconnection
      document.addEventListener('visibilitychange', this.handleVisibilityChange.bind(this))
      window.addEventListener('online', this.handleOnline.bind(this))
      const handleUse = this.handleUse.bind(this)
      // Capture: a scroll inside the page does not bubble to the window.
      USE_EVENTS.forEach(type => window.addEventListener(type, handleUse, { capture: true, passive: true }))
      this.isHidden = document.hidden
      this.watchForRest()
    }
  }

  /**
   * Subscribe to SSE events
   * Returns unsubscribe function
   */
  subscribe(
    eventTypes: string | string[] | readonly string[],
    callback: (event: SSEEvent) => void,
    componentName?: string
  ): () => void {
    const id = `${componentName || 'unknown'}_${Date.now()}_${Math.random()}`
    const types: string[] = Array.isArray(eventTypes) ? [...eventTypes] as string[] : [eventTypes as string]

    this.subscriptions.set(id, {
      id,
      eventTypes: types,
      callback,
      component: componentName
    })

    // Auto-connect if not already connected
    if (!this.isConnected && !this.isConnecting) {
      this.connect()
    }

    // Return unsubscribe function
    return () => {
      // Debug: Unsubscribing from SSE events
      this.subscriptions.delete(id)

      // Disconnect if no more subscriptions
      if (this.subscriptions.size === 0) {
        this.disconnect()
      }
    }
  }

  /**
   * Subscribe to connection state changes
   */
  onConnectionChange(callback: (connected: boolean) => void): () => void {
    this.connectionListeners.add(callback)

    // Call immediately with current state
    callback(this.isConnected)

    return () => {
      this.connectionListeners.delete(callback)
    }
  }

  /**
   * Subscribe to reconnection events (called when connection is re-established after disconnect)
   */
  onReconnection(callback: (gap: ConnectionGap) => void): () => void {
    this.reconnectionListeners.add(callback)

    return () => {
      this.reconnectionListeners.delete(callback)
    }
  }

  /**
   * Get current connection status
   */
  getConnectionStatus() {
    return {
      isConnected: this.isConnected,
      isConnecting: this.isConnecting,
      connectionAttempts: this.connectionAttempts,
      subscriptionCount: this.subscriptions.size,
      lastEventTime: this.lastEventTime
    }
  }

  /**
   * Establish SSE connection
   */
  private async connect() {
    if (this.isConnecting || this.isConnected || this.isAtRest) {
      return
    }

    // Claimed BEFORE the session read (AWTD-1624). Claimed after it, every
    // component that subscribed while the read was in flight started its own
    // connect, and one page load opened six EventSources.
    this.isConnecting = true

    // Check if user is authenticated - with error handling
    let session
    try {
      session = await getSession()
    } catch (error) {
      log.warn({ error }, '🔗 [SSE Manager] Failed to get session, retrying in 2s:')
      this.isConnecting = false
      // Retry session fetch after a short delay
      setTimeout(() => this.connect(), 2000)
      return
    }

    if (!session?.user) {
      this.isConnecting = false
      // Only log in development - this is expected for logged-out users
      if (process.env.NODE_ENV === 'development') {
        log.info('🔗 [SSEManager] No session/user, skipping SSE connection')
      }
      // getSession also answers null when it cannot reach the server. A page that had a stream was
      // signed in, so that is the likelier reason and it keeps trying (ADEV-1602).
      if (this.wasDisconnected) this.scheduleRetry()
      return
    }

    // The page came to rest while the session was read.
    if (this.isAtRest) {
      this.isConnecting = false
      return
    }

    // Close existing connection if any
    if (this.eventSource) {
      this.eventSource.close()
      this.eventSource = null
    }

    try {
      // If reconnecting after disconnect, include 'since' param to recover missed events
      // clientId: this tab's own edits are not echoed back to it (AWTD-1497).
      const clientParam = `${CLIENT_ID_QUERY_PARAM}=${browserClientId()}`
      let sseUrl = `/api/sse?${clientParam}`
      const { sinceMs } = this.resume()
      if (this.wasDisconnected && sinceMs !== null) {
        sseUrl = `/api/sse?since=${sinceMs}&${clientParam}`
        log.info({ since: new Date(sinceMs).toISOString() }, '🔗 [SSEManager] Reconnecting')
      }

      this.eventSource = new EventSource(sseUrl, { withCredentials: true })
      this.eventSource.onopen = this.handleOpen.bind(this)
      this.eventSource.onmessage = this.handleMessage.bind(this)
      this.eventSource.onerror = this.handleError.bind(this)

    } catch (error) {
      log.error({ err: error }, '🔗 [SSE Manager] ❌ FATAL: Failed to create EventSource:')
      log.error({
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : 'No stack trace'
      }, '🔗 [SSE Manager] Error details:')
      this.handleError(error as Event)
    }
  }

  /** On the server's clock: its last ping, and the time since. This device's own can be wrong. */
  private resume() {
    if (!this.lastPing) return liveResume({ lastPingMs: null, nowMs: Date.now() })
    const { sentAt, heardAt } = this.lastPing
    return liveResume({ lastPingMs: sentAt, nowMs: sentAt + Date.now() - heardAt })
  }

  /**
   * Handle SSE connection open
   */
  private handleOpen() {
    this.isConnecting = false
    this.isConnected = true
    this.connectionAttempts = 0
    this.lastEventTime = Date.now()

    // Start heartbeat monitoring
    this.startHeartbeatMonitoring()

    // Clear any reconnection timeout
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout)
      this.reconnectTimeout = null
    }

    // Notify connection listeners
    this.connectionListeners.forEach(callback => callback(true))

    // If this is a reconnection (was previously disconnected), notify reconnection listeners
    if (this.wasDisconnected) {
      if (process.env.NODE_ENV === 'development') {
        log.info('🔄 [SSE Manager] Reconnected - notifying listeners')
      }
      // A computer that slept through the refresh can come back too late for the replay (ADEV-1678).
      const planned = this.isPlannedGap && !this.resume().readEverything
      this.reconnectionListeners.forEach(callback => {
        try {
          callback({ planned })
        } catch (error) {
          log.error({ err: error }, '❌ [SSE Manager] Error in reconnection listener:')
        }
      })
      this.wasDisconnected = false
    }
  }

  // Dedup: track recently dispatched events to suppress rapid-fire duplicates from the server
  private recentEventKeys = new Map<string, number>()

  /** The last changes handed on, so one that is replayed is not handed on again. */
  private handedOn = new Set<string>()

  /**
   * Handle incoming SSE messages
   */
  private handleMessage(event: MessageEvent) {
    try {
      const eventData: SSEEvent = safeEventParse<SSEEvent>(
        event.data,
        {
          type: 'error',
          timestamp: new Date().toISOString(),
          data: { error: 'Invalid event data' }
        }
      )

      // Skip error events (parsing failed)
      if (eventData.type === 'error' && eventData.data?.error === 'Invalid event data') {
        log.warn('⚠️ [SSE Manager] Skipping invalid event data')
        return
      }

      // Update last event time and restart heartbeat monitoring
      this.lastEventTime = new Date(eventData.timestamp).getTime()
      this.startHeartbeatMonitoring()

      // The first thing heard starts the record, and after that only a ping moves it. A change does
      // not: one that arrives live can overtake older ones still being replayed.
      if (this.lastPing === null || eventData.type === 'ping') {
        this.lastPing = { sentAt: this.lastEventTime, heardAt: Date.now() }
      }

      // Handle reconnect event from server (graceful close before timeout)
      if (eventData.type === 'reconnect') {
        if (process.env.NODE_ENV === 'development') {
          log.info(eventData.data?.reason || 'Unknown reason', '🔄 [SSE Manager] Server requested graceful reconnection:')
        }
        this.handleGracefulReconnect()
        return
      }

      // Skip ping events
      if (eventData.type === 'ping') {
        return
      }

      // Dedup: suppress rapid-fire identical events (same type + entity within 1s)
      const entityId = eventData.data?.taskId || eventData.data?.task?.id ||
                       eventData.data?.commentId || eventData.data?.comment?.id ||
                       eventData.data?.listId || eventData.data?.list?.id ||
                       eventData.data?.channelId
      // A replayed change carries the time it was first sent, so it is recognised whenever it comes.
      const identity = `${eventData.type}:${entityId}:${eventData.timestamp}:${event.data.length}`
      if (this.handedOn.has(identity)) return
      this.handedOn.add(identity)
      if (this.handedOn.size > 200) this.handedOn.delete(this.handedOn.values().next().value!)

      if (entityId) {
        const dedupKey = `${eventData.type}:${entityId}`
        const now = Date.now()
        const lastSeen = this.recentEventKeys.get(dedupKey)
        if (lastSeen && now - lastSeen < 1000) {
          return // Suppress duplicate
        }
        this.recentEventKeys.set(dedupKey, now)
        // Prune old entries
        if (this.recentEventKeys.size > 200) {
          const cutoff = now - 10000
          for (const [key, ts] of this.recentEventKeys) {
            if (ts < cutoff) this.recentEventKeys.delete(key)
          }
        }
      }

      // Route event to relevant subscribers
      this.routeEvent(eventData)

    } catch (error) {
      log.error({ err: error }, '❌ [SSE Manager] Error parsing SSE event:')
    }
  }

  /**
   * Route events to subscribers
   */
  private routeEvent(event: SSEEvent) {
    this.subscriptions.forEach(subscription => {
      // Check if this subscription cares about this event type
      if (subscription.eventTypes.includes(event.type) || subscription.eventTypes.includes('*')) {
        try {
          subscription.callback(event)
        } catch (error) {
          log.error({ err: error }, `❌ [SSE Manager] Error in subscription ${subscription.id}:`)
        }
      }
    })
  }

  /**
   * Handle graceful reconnection requested by server
   */
  private handleGracefulReconnect() {
    // Set flag to prevent error logging and connection attempt counting
    this.isGracefulReconnect = true
    this.wasDisconnected = true
    this.isPlannedGap = true

    // Close current connection
    if (this.eventSource) {
      this.eventSource.close()
      this.eventSource = null
    }

    this.isConnected = false
    this.isConnecting = false

    // Reconnect immediately (the error handler will be called but will be ignored)
    setTimeout(() => {
      this.isGracefulReconnect = false
      this.connect()
    }, 100)
  }

  /**
   * Handle SSE connection errors
   */
  private handleError(error: Event) {
    // Skip error handling if this is a graceful reconnect
    if (this.isGracefulReconnect) {
      return
    }

    // Check if this is a normal close (readyState === CLOSED)
    const eventSource = error.target as EventSource
    const isNormalClose = eventSource?.readyState === EventSource.CLOSED

    // Only log errors in development for unexpected failures
    if (process.env.NODE_ENV === 'development' && !isNormalClose) {
      log.error({ err: error }, '❌ [SSE Manager] SSE Error:')
    }

    this.isConnecting = false
    this.isConnected = false
    this.wasDisconnected = true // Mark as disconnected for reconnection detection

    // Notify connection listeners
    this.connectionListeners.forEach(callback => callback(false))

    // Close and cleanup
    if (this.eventSource) {
      this.eventSource.close()
      this.eventSource = null
    }

    this.scheduleRetry()
  }

  private scheduleRetry() {
    this.isPlannedGap = false
    this.connectionAttempts++

    // Use exponential backoff for reconnection (max 30 seconds)
    const delay = Math.min(3000 * Math.pow(2, Math.min(this.connectionAttempts - 1, 3)), 30000)

    // Circuit breaker: stop trying after 10 consecutive failures
    if (this.connectionAttempts >= 10) {
      log.warn('🚫 [SSE Manager] Circuit breaker activated - too many consecutive failures')
      return
    }

    // Schedule reconnection if we have active subscriptions
    if (this.subscriptions.size > 0 && !this.reconnectTimeout) {
      // Debug: Scheduling reconnection
      this.reconnectTimeout = setTimeout(() => {
        this.reconnectTimeout = null
        this.connect()
      }, delay)
    }
  }

  /**
   * Start heartbeat monitoring
   */
  private startHeartbeatMonitoring() {
    // Clear any existing heartbeat timeout
    if (this.heartbeatTimeout) {
      clearTimeout(this.heartbeatTimeout)
    }

    // Set timeout for 60 seconds (server pings every 15s, so this allows 4 missed pings)
    this.heartbeatTimeout = setTimeout(() => {
      log.warn('💓 [SSE Manager] Heartbeat timeout - no ping received for 60 seconds')

      // Trigger reconnection
      if (this.eventSource) {
        this.handleError({ type: 'heartbeat_timeout' } as Event)
      }
    }, 60000)
  }

  /**
   * Handle page visibility changes
   */
  private handleVisibilityChange() {
    this.isHidden = document.hidden
    this.shownOrHiddenAt = Date.now()
    if (document.hidden) {
      this.watchForRest()
      return
    }
    this.handleUse()
    this.connectNow()
  }

  /** Somebody is using the page: note it, and reconnect one that was at rest. */
  private handleUse() {
    // A hidden page can still be sent events; only showing it counts.
    if (this.isHidden) return
    this.lastUsedAt = Date.now()
    if (!this.isAtRest) return
    this.isAtRest = false
    this.watchForRest()
    this.connectNow()
  }

  /** One timer, for the next moment the page could come to rest. Use only moves that moment on. */
  private watchForRest() {
    if (this.restTimeout) clearTimeout(this.restTimeout)
    this.restTimeout = null
    if (this.isAtRest) return
    const { closesInSecs } = liveConnection({
      onScreen: !this.isHidden,
      changedSecsAgo: secsSince(this.shownOrHiddenAt),
      usedSecsAgo: this.lastUsedAt === null ? null : secsSince(this.lastUsedAt),
    })
    if (closesInSecs === null) this.rest()
    else this.restTimeout = setTimeout(() => this.watchForRest(), closesInSecs * 1000)
  }

  private rest() {
    this.isAtRest = true
    this.disconnect()
    this.wasDisconnected = true
    this.isPlannedGap = false
  }

  /**
   * The network is back. Retries stop after 10 failures, so without this a page offline for a few
   * minutes heard nothing more until it was hidden and shown (ADEV-1602). A page with no stream has
   * missed events, one opened offline included, so whoever listens for reconnections is told.
   */
  private handleOnline() {
    if (!this.isConnected) {
      this.wasDisconnected = true
      this.isPlannedGap = false
    }
    this.connectNow()
  }

  /** Connect without waiting for the next retry, and start the retry count again. */
  private connectNow() {
    if (this.isConnected || this.subscriptions.size === 0) return
    this.connectionAttempts = 0
    this.connect()
  }

  /**
   * Disconnect from SSE
   */
  private disconnect() {
    // Debug: Disconnecting from SSE

    this.isConnecting = false
    this.isConnected = false

    // Clear all timeouts
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout)
      this.reconnectTimeout = null
    }

    if (this.heartbeatTimeout) {
      clearTimeout(this.heartbeatTimeout)
      this.heartbeatTimeout = null
    }

    // Close EventSource
    if (this.eventSource) {
      this.eventSource.close()
      this.eventSource = null
    }

    this.connectionAttempts = 0

    // Notify connection listeners
    this.connectionListeners.forEach(callback => callback(false))
  }
}

// Create singleton instance
export const SSEManager = new SSEManagerClass()

// Export default instance
export default SSEManager