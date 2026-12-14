-- A team keeps one leader: whoever of its leaders joined first (a missing join date counts as
-- last, and the lower membership id breaks a tie). Its other leaders become its deputies. Apart
-- from the migration adding 'deputy': Postgres refuses a new enum value in the transaction that
-- added it.
UPDATE "team_memberships" AS m
SET "role" = 'deputy'
WHERE m."role" = 'leader'
  AND EXISTS (
    SELECT 1 FROM "team_memberships" AS first
    WHERE first."team_id" = m."team_id"
      AND first."role" = 'leader'
      AND (COALESCE(first."joined_at", 'infinity'), first."id")
        < (COALESCE(m."joined_at", 'infinity'), m."id")
  );
