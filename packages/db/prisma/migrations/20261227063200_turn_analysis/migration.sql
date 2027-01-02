-- NULL keeps earlier recordings and baseline meetings outside recovery.
ALTER TABLE "canonical_turns" ADD COLUMN "analysis" JSONB;
ALTER TABLE "canonical_turns" ADD CONSTRAINT "canonical_turns_analysis"
  CHECK ("analysis" IS NULL OR (
    revision = 1
    AND jsonb_typeof("analysis") = 'object'
    AND "analysis" ?& ARRAY['version','state','attempt']
    AND "analysis"->'version' = '1'::jsonb
    AND jsonb_typeof("analysis"->'state') = 'string'
    AND "analysis"->>'state' IN ('pending','filtered','deferred','complete','recovered','unresolved')
    AND jsonb_typeof("analysis"->'attempt') = 'number'
    AND "analysis"->>'attempt' ~ '^[0-9]{1,6}$'
  )) NOT VALID;
