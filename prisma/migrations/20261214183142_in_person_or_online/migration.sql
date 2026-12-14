-- A project is online, or in person: anywhere in its chapter's country, in a local group's area,
-- or in a named town or city. COUNTRY_WIDE ("Across the country") is left on the projects and
-- templates that have it, as not yet saying which; people mark each one in the app.
ALTER TYPE "ProjectReach" ADD VALUE 'NATIONWIDE';
ALTER TYPE "ProjectReach" ADD VALUE 'CITY';

ALTER TABLE "work_items" ADD COLUMN "city" TEXT,
ALTER COLUMN "reach" SET DEFAULT 'REMOTE';

ALTER TABLE "volunteers" ADD COLUMN "online_only" BOOLEAN NOT NULL DEFAULT false;
