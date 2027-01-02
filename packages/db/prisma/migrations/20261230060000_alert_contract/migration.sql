-- Imported and pre-migration recordings have no trusted mode to backfill.
ALTER TABLE "meeting_runtimes" ADD COLUMN "alertContract" TEXT;
ALTER TABLE "meeting_runtimes" ADD CONSTRAINT "meeting_runtimes_alert_contract"
  CHECK ("alertContract" IN ('baseline-v1', 'shadow-v1', 'grouped-v1')) NOT VALID;
