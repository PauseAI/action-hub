-- CreateEnum
CREATE TYPE "TeamInviteStatus" AS ENUM ('pending', 'accepted', 'declined', 'withdrawn');

-- AlterTable
ALTER TABLE "volunteers" ADD COLUMN     "approved_via_invite_id" INTEGER;

-- CreateTable
CREATE TABLE "team_invites" (
    "id" SERIAL NOT NULL,
    "team_id" INTEGER NOT NULL,
    "project_id" INTEGER,
    "email" TEXT NOT NULL,
    "status" "TeamInviteStatus" NOT NULL DEFAULT 'pending',
    "invited_by_id" INTEGER NOT NULL,
    "accepted_by_id" INTEGER,
    "accepted_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "emailed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_invites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_team_invites_email_status" ON "team_invites"("email", "status");

-- CreateIndex
CREATE INDEX "idx_team_invites_team_status" ON "team_invites"("team_id", "status");

-- AddForeignKey
ALTER TABLE "team_invites" ADD CONSTRAINT "team_invites_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "team_invites" ADD CONSTRAINT "team_invites_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "work_items"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "team_invites" ADD CONSTRAINT "team_invites_invited_by_id_fkey" FOREIGN KEY ("invited_by_id") REFERENCES "volunteers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "team_invites" ADD CONSTRAINT "team_invites_accepted_by_id_fkey" FOREIGN KEY ("accepted_by_id") REFERENCES "volunteers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "volunteers" ADD CONSTRAINT "volunteers_approved_via_invite_id_fkey" FOREIGN KEY ("approved_via_invite_id") REFERENCES "team_invites"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

