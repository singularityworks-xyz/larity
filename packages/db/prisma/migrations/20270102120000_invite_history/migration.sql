ALTER TABLE "org_invites"
  ADD COLUMN "revokedAt" TIMESTAMP(3),
  ALTER COLUMN "invitedByUserId" DROP NOT NULL,
  DROP CONSTRAINT "org_invites_invitedByUserId_fkey";

ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_invitedByUserId_fkey"
  FOREIGN KEY ("invitedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
