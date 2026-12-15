-- Apply to the verified Find Me schema before deploying the scheduling client.
-- These defaults preserve existing game state, leases and payment evidence.
ALTER TABLE "__FINDME_SCHEMA__"."GenerationJob"
  ADD COLUMN IF NOT EXISTS "lastServedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "nextEligibleAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "noProgressSince" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "noProgressClaims" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "GenerationJob_status_nextEligibleAt_lastServedAt_idx"
  ON "__FINDME_SCHEMA__"."GenerationJob" ("status", "nextEligibleAt", "lastServedAt");
