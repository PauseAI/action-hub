-- AlterTable
ALTER TABLE "work_items" ADD COLUMN     "meeting_id" INTEGER;

-- CreateIndex
CREATE INDEX "idx_work_items_meeting" ON "work_items"("meeting_id");

-- AddForeignKey
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "meetings"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

