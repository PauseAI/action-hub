-- Clears what account deletion and application anonymisation left on volunteer tombstones, the
-- address on deletion requests, and the deleted person's name in notifications about it.

-- BEGIN scrub
-- Tombstones: '[Deleted User]', deleted, no address, not merged into another account.
UPDATE "volunteers"
SET "application_message" = NULL,
    "application_admin_notes" = NULL,
    "application_applicant_notes" = NULL,
    "suspension_reason" = NULL,
    "contact_preference" = NULL,
    "time_zone" = NULL
WHERE "name" = '[Deleted User]'
  AND "deleted_at" IS NOT NULL
  AND "email" IS NULL
  AND "merged_into_id" IS NULL;

UPDATE "deletion_requests" SET "volunteer_email" = NULL WHERE "volunteer_email" IS NOT NULL;

-- Every notification shape deletion has written, each naming the deleted person.
UPDATE "notifications"
SET "title" = 'A member has deleted their account'
WHERE "type" = 'account_deleted_impact';

UPDATE "notifications"
SET "body" = regexp_replace("body", '^([0-9]+ tasks? in ''.*'') assigned to .* need a new assignee\.$', '\1 need a new assignee.')
WHERE "type" IN ('account_deleted_impact', 'task_assignee_deleted');

UPDATE "notifications"
SET "body" = regexp_replace("body", '^(''.*'' needs a new owner) — .* has deleted their account\.$', '\1.')
WHERE "type" = 'project_owner_deleted';
-- END scrub
