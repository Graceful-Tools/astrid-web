-- ADEV-1761: the agent a person's computer answers Messages with, so Settings can show it.
-- Additive: a nullable column, empty until that computer checks in or claims a message.
ALTER TABLE "ChatComputer" ADD COLUMN "harness" TEXT;
