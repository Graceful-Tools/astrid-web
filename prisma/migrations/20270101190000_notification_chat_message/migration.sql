-- ADEV-1701: a chat mention is kept in the bell. Additive: a nullable column, empty on every existing row.
ALTER TABLE "Notification" ADD COLUMN "chatMessageId" TEXT;
CREATE INDEX "Notification_chatMessageId_idx" ON "Notification"("chatMessageId");
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_chatMessageId_fkey" FOREIGN KEY ("chatMessageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
