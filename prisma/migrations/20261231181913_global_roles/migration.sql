-- CreateEnum
CREATE TYPE "GlobalRoleKind" AS ENUM ('COMMUNITY_ORGANISER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ChapterAuditAction" ADD VALUE 'GLOBAL_ROLE_APPOINTED';
ALTER TYPE "ChapterAuditAction" ADD VALUE 'GLOBAL_ROLE_REMOVED';

-- CreateTable
CREATE TABLE "global_roles" (
    "id" SERIAL NOT NULL,
    "volunteer_id" INTEGER NOT NULL,
    "role" "GlobalRoleKind" NOT NULL,
    "appointed_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "global_roles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_global_roles_appointed_by" ON "global_roles"("appointed_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "global_roles_volunteer_id_role_key" ON "global_roles"("volunteer_id", "role");

-- AddForeignKey
ALTER TABLE "global_roles" ADD CONSTRAINT "global_roles_volunteer_id_fkey" FOREIGN KEY ("volunteer_id") REFERENCES "volunteers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "global_roles" ADD CONSTRAINT "global_roles_appointed_by_id_fkey" FOREIGN KEY ("appointed_by_id") REFERENCES "volunteers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

