-- CreateTable
CREATE TABLE "chapter_tools" (
    "id" SERIAL NOT NULL,
    "national_chapter_id" INTEGER NOT NULL,
    "purpose" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "other_name" TEXT,
    "link" TEXT,
    "note" TEXT,
    "updated_by_id" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chapter_tools_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_chapter_tools_chapter_purpose" ON "chapter_tools"("national_chapter_id", "purpose");

-- AddForeignKey
ALTER TABLE "chapter_tools" ADD CONSTRAINT "chapter_tools_national_chapter_id_fkey" FOREIGN KEY ("national_chapter_id") REFERENCES "national_chapters"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "chapter_tools" ADD CONSTRAINT "chapter_tools_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "volunteers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

