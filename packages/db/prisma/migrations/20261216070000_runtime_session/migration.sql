ALTER TABLE meeting_runtimes ADD COLUMN "sessionId" TEXT;
CREATE UNIQUE INDEX "meeting_runtimes_sessionId_key" ON meeting_runtimes ("sessionId");
ALTER TABLE meeting_stages ADD COLUMN result JSONB;
