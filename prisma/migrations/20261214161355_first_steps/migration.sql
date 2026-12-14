-- CreateTable
CREATE TABLE "first_steps" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "url" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "country" TEXT,
    "national_chapter_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "first_steps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_first_steps_country" ON "first_steps"("country");

-- CreateIndex
CREATE INDEX "idx_first_steps_chapter" ON "first_steps"("national_chapter_id");

-- AddForeignKey
ALTER TABLE "first_steps" ADD CONSTRAINT "first_steps_country_fkey" FOREIGN KEY ("country") REFERENCES "countries"("code") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "first_steps" ADD CONSTRAINT "first_steps_national_chapter_id_fkey" FOREIGN KEY ("national_chapter_id") REFERENCES "national_chapters"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

