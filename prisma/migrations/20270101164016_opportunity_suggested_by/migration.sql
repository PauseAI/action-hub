-- AlterTable
ALTER TABLE "opportunities" ADD COLUMN     "suggested_by_chapter_id" INTEGER;

-- CreateIndex
CREATE INDEX "idx_opportunities_suggested_by_chapter" ON "opportunities"("suggested_by_chapter_id");

-- AddForeignKey
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_suggested_by_chapter_id_fkey" FOREIGN KEY ("suggested_by_chapter_id") REFERENCES "national_chapters"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

