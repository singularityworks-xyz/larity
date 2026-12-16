ALTER TABLE important_points ADD COLUMN "commitmentStatus" TEXT
CHECK ("commitmentStatus" IN ('tentative','confirmed','contradicted','superseded'));

CREATE OR REPLACE FUNCTION enforce_runtime_transition() RETURNS trigger LANGUAGE plpgsql AS $$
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
     (OLD.state='CREATED' AND NEW.state='PROCESSING' AND NEW.generation=0
      AND NEW.manifest->>'source'='import' AND EXISTS (
        SELECT 1 FROM meetings m JOIN transcripts t ON t."meetingId"=m.id
        WHERE m.id=NEW."meetingId" AND m.status='ENDED' AND length(trim(t.content))>0
      )) OR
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
