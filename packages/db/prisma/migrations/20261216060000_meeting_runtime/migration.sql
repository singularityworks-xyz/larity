-- CreateEnum
CREATE TYPE "RuntimeState" AS ENUM ('CREATED', 'LIVE', 'DRAINING', 'SEALED', 'PROCESSING', 'READY', 'PARTIAL', 'FAILED');

-- CreateEnum
CREATE TYPE "ProcessingStage" AS ENUM ('TRANSCRIBE_MIC', 'TRANSCRIBE_SYSTEM', 'RECONCILE', 'SUMMARY', 'INDEX', 'CLEANUP');

-- CreateTable
CREATE TABLE "meeting_runtimes" (
    "meetingId" TEXT NOT NULL,
    "state" "RuntimeState" NOT NULL DEFAULT 'CREATED',
    "generation" INTEGER NOT NULL DEFAULT 0,
    "owner" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "endedAt" TIMESTAMPTZ(3),
    "deleteBy" TIMESTAMPTZ(3),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "manifest" JSONB,

    CONSTRAINT "meeting_runtimes_pkey" PRIMARY KEY ("meetingId")
);

-- CreateTable
CREATE TABLE "recording_segments" (
    "meetingId" TEXT NOT NULL,
    "generation" INTEGER NOT NULL,
    "channel" INTEGER NOT NULL,
    "offsetSamples" BIGINT NOT NULL,
    "lengthSamples" INTEGER NOT NULL,
    "objectKey" TEXT,
    "gapReason" TEXT,

    CONSTRAINT "recording_segments_pkey" PRIMARY KEY ("meetingId","channel","offsetSamples")
);

-- CreateTable
CREATE TABLE "canonical_turns" (
    "meetingId" TEXT NOT NULL,
    "turnId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "channel" INTEGER NOT NULL,
    "offsetSamples" BIGINT NOT NULL,
    "lengthSamples" INTEGER NOT NULL,
    "speaker" JSONB NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "canonical_turns_pkey" PRIMARY KEY ("meetingId","turnId","revision")
);

-- CreateTable
CREATE TABLE "turn_evidence" (
    "meetingId" TEXT NOT NULL,
    "turnId" TEXT NOT NULL,
    "turnRevision" INTEGER NOT NULL,
    "factId" TEXT NOT NULL,
    "factVersion" INTEGER NOT NULL,

    CONSTRAINT "turn_evidence_pkey" PRIMARY KEY ("meetingId","factId","factVersion","turnId","turnRevision")
);

-- CreateTable
CREATE TABLE "meeting_stages" (
    "meetingId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "stage" "ProcessingStage" NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "meeting_stages_pkey" PRIMARY KEY ("meetingId","revision","stage")
);

-- CreateTable
CREATE TABLE "meeting_outbox" (
    "meetingId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "stage" "ProcessingStage" NOT NULL,
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMPTZ(3),

    CONSTRAINT "meeting_outbox_pkey" PRIMARY KEY ("meetingId","revision","stage")
);

-- CreateIndex
CREATE INDEX "meeting_runtimes_state_leaseUntil_idx" ON "meeting_runtimes"("state", "leaseUntil");

-- CreateIndex
CREATE INDEX "meeting_runtimes_deleteBy_idx" ON "meeting_runtimes"("deleteBy");

-- CreateIndex
CREATE UNIQUE INDEX "recording_segments_objectKey_key" ON "recording_segments"("objectKey");

-- CreateIndex
CREATE INDEX "canonical_turns_meetingId_offsetSamples_idx" ON "canonical_turns"("meetingId", "offsetSamples");

-- CreateIndex
CREATE INDEX "turn_evidence_meetingId_turnId_turnRevision_idx" ON "turn_evidence"("meetingId", "turnId", "turnRevision");

-- CreateIndex
CREATE INDEX "meeting_outbox_sentAt_availableAt_idx" ON "meeting_outbox"("sentAt", "availableAt");

-- AddForeignKey
ALTER TABLE "meeting_runtimes" ADD CONSTRAINT "meeting_runtimes_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "meetings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recording_segments" ADD CONSTRAINT "recording_segments_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "meeting_runtimes"("meetingId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "canonical_turns" ADD CONSTRAINT "canonical_turns_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "meeting_runtimes"("meetingId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "turn_evidence" ADD CONSTRAINT "turn_evidence_meetingId_turnId_turnRevision_fkey" FOREIGN KEY ("meetingId", "turnId", "turnRevision") REFERENCES "canonical_turns"("meetingId", "turnId", "revision") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_stages" ADD CONSTRAINT "meeting_stages_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "meeting_runtimes"("meetingId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_outbox" ADD CONSTRAINT "meeting_outbox_meetingId_revision_stage_fkey" FOREIGN KEY ("meetingId", "revision", "stage") REFERENCES "meeting_stages"("meetingId", "revision", "stage") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE meeting_runtimes
  ADD CONSTRAINT runtime_generation CHECK (generation >= 0 AND revision > 0),
  ADD CONSTRAINT runtime_lease CHECK (
    (state IN ('LIVE','DRAINING')) = (owner IS NOT NULL)
    AND (owner IS NULL) = ("leaseUntil" IS NULL)
    AND (owner IS NULL OR (length(owner)>0 AND generation>0))
  ),
  ADD CONSTRAINT runtime_retention CHECK (
    (state IN ('CREATED','LIVE')) = ("endedAt" IS NULL)
    AND ("endedAt" IS NULL) = ("deleteBy" IS NULL)
    AND "deleteBy" = "endedAt" + interval '3 hours'
  ),
  ADD CONSTRAINT runtime_sealed CHECK (
    (state IN ('CREATED','LIVE','DRAINING')) = (manifest IS NULL)
  );

ALTER TABLE recording_segments ADD CONSTRAINT segment_valid CHECK (
  channel IN (0,1) AND generation>0 AND "offsetSamples">=0 AND "lengthSamples">0
  AND num_nonnulls("objectKey","gapReason")=1
);
ALTER TABLE canonical_turns ADD CONSTRAINT turn_valid CHECK (
  channel IN (0,1) AND revision>0 AND "offsetSamples">=0 AND "lengthSamples">0
  AND length(trim(text))>0
);
ALTER TABLE meeting_stages ADD CONSTRAINT stage_valid CHECK (revision>0 AND attempts>=0);

CREATE FUNCTION enforce_runtime_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.state <> 'CREATED' OR NEW.generation <> 0 THEN
      RAISE EXCEPTION 'Runtime must begin at CREATED';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.generation < OLD.generation OR
     (OLD.owner IS DISTINCT FROM NEW.owner AND NEW.owner IS NOT NULL AND NEW.generation <= OLD.generation)
     OR (OLD."endedAt" IS NOT NULL AND NEW."endedAt" IS DISTINCT FROM OLD."endedAt")
     OR (OLD.manifest IS NOT NULL AND NEW.manifest IS DISTINCT FROM OLD.manifest) THEN
    RAISE EXCEPTION 'Runtime ownership, end time or sealed manifest violation';
  END IF;
  IF NEW.state = OLD.state OR
     (OLD.state='CREATED' AND NEW.state='LIVE') OR
     (OLD.state='LIVE' AND NEW.state='DRAINING') OR
     (OLD.state='DRAINING' AND NEW.state='SEALED') OR
     (OLD.state IN ('SEALED','PARTIAL','FAILED') AND NEW.state='PROCESSING') OR
     (OLD.state='PROCESSING' AND NEW.state IN ('READY','PARTIAL','FAILED')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Illegal meeting transition % to %', OLD.state, NEW.state;
END;
$$;
CREATE TRIGGER runtime_transition BEFORE INSERT OR UPDATE ON meeting_runtimes
FOR EACH ROW EXECUTE FUNCTION enforce_runtime_transition();

-- A cascading client or meeting deletion must not orphan uploaded audio.
CREATE FUNCTION protect_pending_recording() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.state IN ('LIVE','DRAINING') OR (OLD.state <> 'CREATED' AND NOT EXISTS (
   SELECT 1 FROM meeting_stages WHERE "meetingId"=OLD."meetingId"
   AND stage='CLEANUP' AND "finishedAt" IS NOT NULL
 )) THEN
   RAISE EXCEPTION 'Meeting recording cleanup is still pending';
 END IF;
 RETURN OLD;
END;
$$;
CREATE TRIGGER pending_recording BEFORE DELETE ON meeting_runtimes
FOR EACH ROW EXECUTE FUNCTION protect_pending_recording();
