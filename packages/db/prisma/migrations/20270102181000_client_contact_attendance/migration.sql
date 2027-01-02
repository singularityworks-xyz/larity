ALTER TABLE "meeting_participants" ADD COLUMN "clientMemberId" TEXT;
ALTER TABLE "meeting_participants" ADD CONSTRAINT "meeting_participants_clientMemberId_fkey"
  FOREIGN KEY ("clientMemberId") REFERENCES "client_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE UNIQUE INDEX "meeting_participants_meetingId_clientMemberId_key" ON "meeting_participants"("meetingId", "clientMemberId");
CREATE INDEX "meeting_participants_clientMemberId_idx" ON "meeting_participants"("clientMemberId");
