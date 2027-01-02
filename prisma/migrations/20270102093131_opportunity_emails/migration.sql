-- CreateEnum
CREATE TYPE "OpportunityEmailKind" AS ENUM ('LEADS', 'GLOBAL');

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "opportunity_email_reply_to" TEXT,
ADD COLUMN     "opportunity_email_to" TEXT;

-- CreateTable
CREATE TABLE "opportunity_emails" (
    "id" SERIAL NOT NULL,
    "kind" "OpportunityEmailKind" NOT NULL,
    "week" DATE NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "discord_text" TEXT,
    "sent_at" TIMESTAMP(3),
    "sent_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_emails_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_opportunity_emails_sent_by" ON "opportunity_emails"("sent_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "opportunity_emails_kind_week_key" ON "opportunity_emails"("kind", "week");

-- AddForeignKey
ALTER TABLE "opportunity_emails" ADD CONSTRAINT "opportunity_emails_sent_by_id_fkey" FOREIGN KEY ("sent_by_id") REFERENCES "volunteers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

