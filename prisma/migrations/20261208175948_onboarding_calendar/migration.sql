-- AlterTable
ALTER TABLE "onboarding_calls" ADD COLUMN     "ics_sequence" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "onboarding_members" ADD COLUMN     "calendar_token" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_members_calendar_token_key" ON "onboarding_members"("calendar_token");

