CREATE TABLE "transcript_reviews" (
  "transcriptId" TEXT PRIMARY KEY REFERENCES "transcripts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "revision" TEXT NOT NULL UNIQUE,
  "overview" JSONB NOT NULL,
  "turnCount" INTEGER NOT NULL
);

CREATE TABLE "transcript_review_turns" (
  "transcriptId" TEXT NOT NULL REFERENCES "transcript_reviews"("transcriptId") ON DELETE CASCADE ON UPDATE CASCADE,
  "position" INTEGER NOT NULL,
  "timestamp" DOUBLE PRECISION NOT NULL,
  "endTime" DOUBLE PRECISION NOT NULL,
  "speaker" TEXT NOT NULL,
  "searchText" TEXT NOT NULL,
  "turn" JSONB NOT NULL,
  PRIMARY KEY ("transcriptId", "position")
);

CREATE INDEX "transcript_review_turns_transcriptId_timestamp_position_idx"
  ON "transcript_review_turns" ("transcriptId", "timestamp", "position");
CREATE INDEX "transcript_review_turns_transcriptId_speaker_position_idx"
  ON "transcript_review_turns" ("transcriptId", "speaker", "position");

CREATE FUNCTION invalidate_transcript_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."content" IS DISTINCT FROM NEW."content" OR OLD."duration" IS DISTINCT FROM NEW."duration" THEN
    DELETE FROM "transcript_reviews" WHERE "transcriptId" = NEW."id";
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "transcripts_invalidate_review"
  AFTER UPDATE OF "content", "duration" ON "transcripts"
  FOR EACH ROW EXECUTE FUNCTION invalidate_transcript_review();
