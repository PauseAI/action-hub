-- DropIndex
DROP INDEX "chapter_plans_national_chapter_id_key";

-- AlterTable
ALTER TABLE "chapter_plans" ADD COLUMN     "published_at" TIMESTAMP(3);

-- A plan saved before versions existed was in force from its last save.
UPDATE "chapter_plans" SET "published_at" = "updated_at";

-- CreateIndex
CREATE INDEX "idx_chapter_plans_chapter_published" ON "chapter_plans"("national_chapter_id", "published_at");
