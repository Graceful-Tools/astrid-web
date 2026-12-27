"use client"

import { createContext, useContext } from "react"

/**
 * Whether the open list has messages for this person (ADEV-1341). Someone else's copy-only public
 * list has none, so neither the Messages pane nor any control that opens it is drawn.
 */
export const ListChatAvailableContext = createContext(true)

export const useListChatAvailable = () => useContext(ListChatAvailableContext)
