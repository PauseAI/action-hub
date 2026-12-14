-- CreateEnum
CREATE TYPE "FirstStepOutcome" AS ENUM ('DONE', 'DISMISSED');

-- CreateTable
CREATE TABLE "first_steps_settled" (
    "first_step_id" INTEGER NOT NULL,
    "volunteer_id" INTEGER NOT NULL,
    "outcome" "FirstStepOutcome" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "first_steps_settled_pkey" PRIMARY KEY ("first_step_id","volunteer_id")
);

-- CreateIndex
CREATE INDEX "idx_first_steps_settled_volunteer" ON "first_steps_settled"("volunteer_id");

-- AddForeignKey
ALTER TABLE "first_steps_settled" ADD CONSTRAINT "first_steps_settled_first_step_id_fkey" FOREIGN KEY ("first_step_id") REFERENCES "first_steps"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "first_steps_settled" ADD CONSTRAINT "first_steps_settled_volunteer_id_fkey" FOREIGN KEY ("volunteer_id") REFERENCES "volunteers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

