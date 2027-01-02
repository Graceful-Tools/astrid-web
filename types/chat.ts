export interface ChatChannel {
  id: string
  listId: string | null
  virtualKey: string | null
  name: string | null
  createdAt: Date
}

export interface ChatMessageAuthor {
  id: string
  name: string | null
  email: string
  image: string | null
  isAIAgent: boolean
  aiAgentType: string | null
}

export interface ChatMessageSecureFile {
  id: string
  originalName: string
  mimeType: string
  fileSize: number
  createdAt: string | Date
}

export interface ChatMessage {
  id: string
  channelId: string
  authorId: string
  author: ChatMessageAuthor
  content: string
  type: 'TEXT' | 'MARKDOWN' | 'ATTACHMENT'
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
  attachmentSize?: number | null
  replyToId?: string | null
  clientRequestId?: string | null
  secureFiles?: ChatMessageSecureFile[]
  createdAt: string
}

/** Where a message is while the sender's own computer answers it (ADEV-1284). */
export type ChatComputerRequestState = 'waiting' | 'working' | 'offline'

/** GET /api/v1/chat/computer */
export interface ChatComputerStatus {
  /** The person chose "I run it" for Messages. */
  enabled: boolean
  /** Set when the deployment's own service answers everyone's Messages (ADEV-1377). */
  answeredBy?: 'service'
  computer: {
    online: boolean
    lastSeenAt: string | null
    name: string | null
    /** The agent it answers with, as it last said (ADEV-1761). Null until it has said one. */
    harness: string | null
  }
  requests: Array<{
    messageId: string
    channelId: string
    state: ChatComputerRequestState
    /** Who is answering, as "{name} is working…" says it. */
    agentName: string | null
    createdAt: string
  }>
}

export interface ChatMessagesResponse {
  messages: ChatMessage[]
  hasMore: boolean
  nextCursor: string | null
}
