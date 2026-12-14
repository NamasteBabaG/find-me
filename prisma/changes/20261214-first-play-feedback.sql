-- Additive migration for the qualified Find Me production project.
-- Execute in the maintenance lane before deploying the new Prisma client.
BEGIN;
SET LOCAL ROLE "findme_owner";

DO $guard$
BEGIN
  IF pg_catalog.obj_description('app'::regnamespace, 'pg_namespace')
     IS NULL OR pg_catalog.obj_description('app'::regnamespace, 'pg_namespace')
     NOT LIKE 'findme-production-bootstrap/v1;project=pazdlpginuhnobeedzyn;source=%' THEN
    RAISE EXCEPTION 'Feedback migration requires the qualified Find Me production namespace';
  END IF;
END;
$guard$;

ALTER TABLE "app"."User" ADD COLUMN IF NOT EXISTS "feedbackOptOutAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "app"."FeedbackResponse" (
  "gameId" TEXT PRIMARY KEY,
  "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sentAt" TIMESTAMP(3),
  "failedAt" TIMESTAMP(3),
  "answeredAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "likeness" TEXT,
  "creation" TEXT,
  "difficulty" TEXT,
  "extras" TEXT,
  "more" TEXT,
  "change" TEXT,
  "contact" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FeedbackResponse_gameId_fkey" FOREIGN KEY ("gameId")
    REFERENCES "app"."Game"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "FeedbackResponse_sentAt_idx" ON "app"."FeedbackResponse" ("sentAt");

ALTER TABLE "app"."FeedbackResponse" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "app"."FeedbackResponse" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "app"."FeedbackResponse" FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "app"."FeedbackResponse" TO "findme_runtime";

DO $policy$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'app' AND tablename = 'FeedbackResponse' AND policyname = 'findme_server_runtime'
  ) THEN
    CREATE POLICY "findme_server_runtime" ON "app"."FeedbackResponse"
      FOR ALL TO "findme_runtime" USING (true) WITH CHECK (true);
  END IF;
END;
$policy$;
COMMENT ON SCHEMA "app" IS 'findme-production-bootstrap/v1;project=pazdlpginuhnobeedzyn;source=61ec0706c1ee2ff0ea4d93b05897b20de3d472e140161e6f33d7c22ddc69b6ad';
COMMIT;
