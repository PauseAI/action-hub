-- AlterTable
ALTER TABLE "onboarding_members" ADD COLUMN     "luma_email_requested_at" TIMESTAMP(3),
ADD COLUMN     "luma_email_token" TEXT,
ADD COLUMN     "pending_luma_email" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_members_luma_email_token_key" ON "onboarding_members"("luma_email_token");

