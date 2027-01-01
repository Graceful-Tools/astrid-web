"use client"

import { createContext, useContext } from "react"

/** The list whose messages the address asks to open (lib/messages-link.ts), until they are open. */
export const MessagesLinkContext = createContext<string | null>(null)

export const useMessagesLink = () => useContext(MessagesLinkContext)
