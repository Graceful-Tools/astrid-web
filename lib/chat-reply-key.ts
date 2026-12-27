/**
 * The idempotency key of an agent's reply to a chat message. Unique in the
 * database and derived from the message, so whichever runtime answers (this
 * server or the sender's own computer), a message gets one reply.
 */
export const replyRequestId = (messageId: string) => `astrid-reply:${messageId}`
