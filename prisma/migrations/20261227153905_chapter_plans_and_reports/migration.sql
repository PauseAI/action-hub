-- CreateTable
CREATE TABLE "chapter_plans" (
    "id" SERIAL NOT NULL,
    "national_chapter_id" INTEGER NOT NULL,
    "mission_fit" TEXT,
    "country_context" TEXT,
    "policy_in_force" TEXT,
    "policy_active_now" TEXT,
    "policy_deciders" TEXT,
    "policy_international" TEXT,
    "policy_leverage" TEXT,
    "risks" TEXT,
    "assumptions" TEXT,
    "updated_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chapter_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chapter_reports" (
    "id" SERIAL NOT NULL,
    "national_chapter_id" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "quarter" INTEGER NOT NULL,
    "public_events" INTEGER,
    "attendees" INTEGER,
    "active_volunteers" INTEGER,
    "volunteers_churned" INTEGER,
    "decision_maker_meetings" INTEGER,
    "decision_maker_emails" INTEGER,
    "media_hits" INTEGER,
    "partners_confirmed" INTEGER,
    "stories_collected" INTEGER,
    "estimated" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "went_well" TEXT,
    "did_not_go_well" TEXT,
    "global_support" TEXT,
    "anything_else" TEXT,
    "submitted_at" TIMESTAMP(3),
    "submitted_by_id" INTEGER,
    "updated_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chapter_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chapter_plans_national_chapter_id_key" ON "chapter_plans"("national_chapter_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_chapter_reports_chapter_quarter" ON "chapter_reports"("national_chapter_id", "year", "quarter");

-- AddForeignKey
ALTER TABLE "chapter_plans" ADD CONSTRAINT "chapter_plans_national_chapter_id_fkey" FOREIGN KEY ("national_chapter_id") REFERENCES "national_chapters"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "chapter_plans" ADD CONSTRAINT "chapter_plans_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "volunteers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "chapter_reports" ADD CONSTRAINT "chapter_reports_national_chapter_id_fkey" FOREIGN KEY ("national_chapter_id") REFERENCES "national_chapters"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "chapter_reports" ADD CONSTRAINT "chapter_reports_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "volunteers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "chapter_reports" ADD CONSTRAINT "chapter_reports_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "volunteers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

