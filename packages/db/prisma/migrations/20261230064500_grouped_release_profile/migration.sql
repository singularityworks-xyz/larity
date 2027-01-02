-- Keep all existing pins valid during the additive migration.
ALTER TABLE "meeting_runtimes"
  DROP CONSTRAINT "meeting_runtimes_alert_contract",
  ADD CONSTRAINT "meeting_runtimes_alert_contract"
    CHECK ("alertContract" IN ('baseline-v1', 'shadow-v1', 'grouped-v1')
      OR "alertContract" ~ '^grouped-v2:(00|10|11)[01]{3}:[0-9a-f]{64}$') NOT VALID;
