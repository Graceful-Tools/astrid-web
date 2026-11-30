"use client"

/**
 * A project's goals and guardrails on the client (ADEV-179), read from
 * GET /api/v1/projects/:id/goals and saved with PUT. One cached read per project, shared by the board
 * strip and the settings editor, so saving in settings updates the strip without a refetch.
 */
import { useCallback, useEffect, useState } from 'react'
import { apiGet, apiPut } from '@/lib/api'
import { storedGoalsAndGuardrails, type GoalsAndGuardrails } from '@/lib/goals-guardrails'

export interface ProjectGoalsState extends GoalsAndGuardrails {
  canEdit: boolean
  /** Tasks that reported serving each goal, by goal id (ADEV-182). */
  workByGoal: Record<string, number>
}

const cache = new Map<string, ProjectGoalsState>()
const inflight = new Map<string, Promise<ProjectGoalsState>>()
const listeners = new Map<string, Set<(state: ProjectGoalsState) => void>>()

function toState(body: unknown): ProjectGoalsState {
  const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const work = record.workByGoal && typeof record.workByGoal === 'object' ? (record.workByGoal as Record<string, number>) : {}
  return { ...storedGoalsAndGuardrails(record), canEdit: record.canEdit === true, workByGoal: work }
}

function publish(projectId: string, state: ProjectGoalsState) {
  cache.set(projectId, state)
  listeners.get(projectId)?.forEach(listener => listener(state))
}

async function fetchGoals(projectId: string): Promise<ProjectGoalsState> {
  const response = await apiGet(`/api/v1/projects/${encodeURIComponent(projectId)}/goals`)
  return toState(await response.json())
}

/** Replace the project's goals and guardrails; resolves to what the server stored. */
export async function saveProjectGoals(projectId: string, value: GoalsAndGuardrails): Promise<ProjectGoalsState> {
  const response = await apiPut(`/api/v1/projects/${encodeURIComponent(projectId)}/goals`, value)
  const state = toState(await response.json())
  publish(projectId, state)
  return state
}

/** `undefined` while loading, and when the read fails: the board shows nothing rather than an error. */
export function useProjectGoals(projectId: string | null | undefined): {
  state: ProjectGoalsState | undefined
  save: (value: GoalsAndGuardrails) => Promise<ProjectGoalsState>
} {
  const [state, setState] = useState<ProjectGoalsState | undefined>(() => (projectId ? cache.get(projectId) : undefined))

  useEffect(() => {
    if (!projectId) {
      setState(undefined)
      return
    }
    let active = true
    const listener = (next: ProjectGoalsState) => { if (active) setState(next) }
    const set = listeners.get(projectId) ?? new Set()
    set.add(listener)
    listeners.set(projectId, set)

    if (cache.has(projectId)) {
      setState(cache.get(projectId))
    } else {
      let request = inflight.get(projectId)
      if (!request) {
        request = fetchGoals(projectId).finally(() => inflight.delete(projectId))
        inflight.set(projectId, request)
      }
      request.then(next => { if (active) publish(projectId, next) }).catch(() => { if (active) setState(undefined) })
    }
    return () => {
      active = false
      set.delete(listener)
    }
  }, [projectId])

  const save = useCallback(
    (value: GoalsAndGuardrails) => {
      if (!projectId) return Promise.reject(new Error('No project'))
      return saveProjectGoals(projectId, value)
    },
    [projectId],
  )

  return { state, save }
}

export interface ListGoalsState extends ProjectGoalsState {
  /** The project holding the goals; null until the first save on a list that is in no project. */
  projectId: string | null
}

/**
 * The goals of a list that is in no project (ADEV-476), from GET /api/v1/lists/:id/goals, saved with
 * PUT on the same path. The first save is what gives the list a project, behind the scenes, so the
 * person never sees the word; `projectId` fills in from the response. A list in a project reads
 * through {@link useProjectGoals} instead. `undefined` while loading and when the read fails.
 */
export function useListGoals(listId: string | null | undefined): {
  state: ListGoalsState | undefined
  save: (value: GoalsAndGuardrails) => Promise<ListGoalsState>
} {
  const [state, setState] = useState<ListGoalsState | undefined>(undefined)

  useEffect(() => {
    setState(undefined)
    if (!listId) return
    let active = true
    apiGet(`/api/v1/lists/${encodeURIComponent(listId)}/goals`)
      .then(response => response.json())
      .then(body => { if (active) setState({ ...toState(body), projectId: typeof body?.projectId === 'string' ? body.projectId : null }) })
      .catch(() => { if (active) setState(undefined) })
    return () => { active = false }
  }, [listId])

  const save = useCallback(
    async (value: GoalsAndGuardrails) => {
      if (!listId) throw new Error('No list')
      const response = await apiPut(`/api/v1/lists/${encodeURIComponent(listId)}/goals`, value)
      const body = await response.json()
      const next: ListGoalsState = { ...toState(body), projectId: typeof body?.projectId === 'string' ? body.projectId : null }
      if (next.projectId) publish(next.projectId, toState(body))
      setState(next)
      return next
    },
    [listId],
  )

  return { state, save }
}

/** Tests only. */
export function __clearProjectGoalsCache() {
  cache.clear()
  inflight.clear()
  listeners.clear()
}
