-- AlterTable
ALTER TABLE "onboarding_settings" ADD COLUMN     "luma_cover_url" TEXT;

-- Events already on Luma take the default cover on the next hourly run.
UPDATE "onboarding_calls" SET "luma_stale" = true
WHERE "luma_event_id" IS NOT NULL AND "cancelled_at" IS NULL AND "starts_at" > now();
