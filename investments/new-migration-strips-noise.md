# `npm run new-migration` writes statements that must be deleted by hand

Size: S. Kind: small fix.

## Problem

`npm run new-migration` always writes an unrelated `ALTER TABLE "schema_migrations"` line, and often a `CREATE EXTENSION` already applied. If `npm run migrate` runs before they're stripped, the migration fails and stays recorded as failed until `prisma migrate resolve --rolled-back`, or is applied and recorded, and an applied migration can't be edited.

## Fix

`scripts/new-migration.ts` strips both statements from the diff it writes.

## Hits

- 2026-09-24: R-08's failed rename let migrate apply it; undoing it needed a hand-run `psql` from the owner
- 2026-10-15: P4-05's enum rename diff carried it
- 2026-10-16: the national chapters migration carried it, with a `CREATE EXTENSION` already applied
- 2026-10-17 (x2): both duplicate-account migrations carried it; the chapter-joining enum migration was run before stripping and left recorded as failed
- 2026-11-11: the call dismissals migration carried both; a chained `new-migration && migrate` failed the same way
- 2026-11-18: the email suppression migration carried both; migrate ran first, failed, and needed `prisma migrate resolve --rolled-back`
- 2026-11-25: the project stages migration carried the `schema_migrations` noise
- 2026-11-25 (x6): every migration in the member-actions series (sessions revoked, application steps, audit index, transfer kinds, suspension, staff merges) carried `schema_migrations` and, after branch switches, a full enum rebuild; the first ran before stripping and was left recorded as failed
- 2026-12-06: the onboarding Luma email confirmation migration carried it; migrate ran first, failed, and needed `prisma migrate resolve --rolled-back`
- 2026-12-14 (x3): all three first-steps migrations carried the `schema_migrations` line, and one also dropped a column the local database had from another branch
- 2026-12-14: the team deputies enum migration carried the `schema_migrations` line
- 2026-12-14: the team invites migration carried the `schema_migrations` line
- 2026-12-30 (x2): both runs for the opportunities migration carried the `schema_migrations` line
- 2026-12-31 (x2): both runs for the opportunity rules migration carried the `schema_migrations` line, and dropped a column the local database had from another branch
- 2026-12-31: the global roles migration carried the `schema_migrations` line, and dropped a column from another branch
- 2026-12-30: the opportunities import migration carried the `schema_migrations` line
- 2026-12-31: the Claude connections migration carried the `schema_migrations` line
- 2027-01-01: the country profiles migration carried the `schema_migrations` line
- 2027-01-01: the suggestions migration carried the `schema_migrations` line
- 2027-01-02: the weekly emails migration carried the `schema_migrations` line
- 2027-01-02: the team meetings migration carried the `schema_migrations` line
- 2027-01-02: the meeting action points migration carried the `schema_migrations` line
- 2027-01-02: the meeting template migration carried the `schema_migrations` line
