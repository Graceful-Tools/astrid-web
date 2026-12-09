"use client"

import { createContext } from "react"

export type ListDefaultViewAction = (listId: string, action: 'set' | 'return') => Promise<void>

/**
 * How the Sort & Filters panel makes a view the list's default, or returns to it (ADEV-697). Offered
 * through context because the panel is four components below the controller and none of the three
 * between them has a use for it. Absent outside the task manager, where the panel then offers no
 * default-view control. Its own file so the panel does not import the request code with it.
 */
export const ListDefaultViewContext = createContext<ListDefaultViewAction | undefined>(undefined)
