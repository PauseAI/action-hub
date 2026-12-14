-- CreateEnum
CREATE TYPE "ProfileStep" AS ENUM ('SKILLS', 'BIO', 'PHOTO');

-- AlterTable
ALTER TABLE "volunteers" ADD COLUMN     "dismissed_profile_steps" "ProfileStep"[] DEFAULT ARRAY[]::"ProfileStep"[];

