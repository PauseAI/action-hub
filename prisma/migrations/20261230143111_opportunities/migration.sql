-- CreateEnum
CREATE TYPE "OpportunityType" AS ENUM ('CONSULTATION', 'CONFERENCE', 'PARLIAMENTARY', 'ELECTION', 'GOVERNMENT_MEETING', 'MEDIA', 'PROTEST', 'FUNDING', 'COALITION', 'OTHER');

-- CreateEnum
CREATE TYPE "OpportunityImportance" AS ENUM ('HIGH', 'MEDIUM', 'LOW');

-- CreateEnum
CREATE TYPE "OpportunityLevel" AS ENUM ('COUNTRY', 'REGIONAL', 'COUNTRY_AND_REGIONAL', 'GLOBAL');

-- CreateEnum
CREATE TYPE "OpportunitySource" AS ENUM ('SCAN', 'PERSON');

-- CreateEnum
CREATE TYPE "OpportunityStatus" AS ENUM ('DOING', 'DONE', 'NOT_FOR_US', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "opportunities" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "suggested_action" TEXT,
    "guide" TEXT,
    "source_url" TEXT,
    "type" "OpportunityType" NOT NULL,
    "importance" "OpportunityImportance" NOT NULL,
    "level" "OpportunityLevel" NOT NULL,
    "all_chapters" BOOLEAN NOT NULL DEFAULT false,
    "action_deadline" DATE,
    "event_start" DATE,
    "event_end" DATE,
    "outcome_note" TEXT,
    "source" "OpportunitySource" NOT NULL,
    "created_by_id" INTEGER,
    "external_ref" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opportunity_countries" (
    "opportunity_id" INTEGER NOT NULL,
    "country_code" TEXT NOT NULL,

    CONSTRAINT "opportunity_countries_pkey" PRIMARY KEY ("opportunity_id","country_code")
);

-- CreateTable
CREATE TABLE "opportunity_responses" (
    "id" SERIAL NOT NULL,
    "opportunity_id" INTEGER NOT NULL,
    "national_chapter_id" INTEGER,
    "status" "OpportunityStatus" NOT NULL,
    "note" TEXT,
    "responded_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_responses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "opportunities_external_ref_key" ON "opportunities"("external_ref");

-- CreateIndex
CREATE INDEX "idx_opportunities_created_by" ON "opportunities"("created_by_id");

-- CreateIndex
CREATE INDEX "idx_opportunity_countries_country" ON "opportunity_countries"("country_code");

-- CreateIndex
CREATE INDEX "idx_opportunity_responses_current" ON "opportunity_responses"("opportunity_id", "national_chapter_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_opportunity_responses_chapter" ON "opportunity_responses"("national_chapter_id");

-- CreateIndex
CREATE INDEX "idx_opportunity_responses_responded_by" ON "opportunity_responses"("responded_by_id");

-- AddForeignKey
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "volunteers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "opportunity_countries" ADD CONSTRAINT "opportunity_countries_opportunity_id_fkey" FOREIGN KEY ("opportunity_id") REFERENCES "opportunities"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "opportunity_countries" ADD CONSTRAINT "opportunity_countries_country_code_fkey" FOREIGN KEY ("country_code") REFERENCES "countries"("code") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "opportunity_responses" ADD CONSTRAINT "opportunity_responses_opportunity_id_fkey" FOREIGN KEY ("opportunity_id") REFERENCES "opportunities"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "opportunity_responses" ADD CONSTRAINT "opportunity_responses_national_chapter_id_fkey" FOREIGN KEY ("national_chapter_id") REFERENCES "national_chapters"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "opportunity_responses" ADD CONSTRAINT "opportunity_responses_responded_by_id_fkey" FOREIGN KEY ("responded_by_id") REFERENCES "volunteers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

