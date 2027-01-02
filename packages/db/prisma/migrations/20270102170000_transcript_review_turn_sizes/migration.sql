-- Older snapshots remain usable. Their page sizes are calculated on demand.
ALTER TABLE "transcript_review_turns" ADD COLUMN "byteSize" INTEGER;
