# GDPR erasure tooling (spec)

Status: draft for review. Nothing here is built yet.

Action Hub gets a log of erasure requests (GDPR Article 17), a page per request that walks the
handler through every service, panels that find and erase a person's data in the two tools
PauseAI built (Action Hub and PauseBot), and a command per backed-up database that erases
everyone on the log again after a restore.

Requests will be rare, a few a year, so the aim is one consistent manual flow with a record at
the end, not automation. The cross-service steps are in the [playbook](https://github.com/PauseAI/infra/blob/gdpr-erasure-playbook/docs/gdpr-erasure-playbook.md) in PauseAI/infra
(`gdpr-erasure-playbook`, #221), and this spec covers only Action Hub's part and the interfaces it
asks of PauseBot and CiviCRM.

## What Action Hub already has

Several parts of this design already exist, and the spec reuses them:

| Already in Action Hub                                                                                    | Where                                                                               | How this spec uses it                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A keyed email hash (HMAC-SHA256 with `EMAIL_HASH_SECRET`)                                                | `suppressionKey`, `lib/email-suppression.ts`                                        | The hash for the request log. No new secret.                                                                                                                    |
| A registry of every way a row points at a person, with a test that fails when a new link is unclassified | `userLinks`, `classificationProblems`, `lib/data-export.ts` (the Article 15 export) | "Find matches" walks the same links. Erasure adds one more classification next to `EXPORTED_LINKS` and `OMITTED_LINKS`, so a new table can't slip past erasure. |
| Self-service account deletion, which anonymises the account in place                                     | `deleteAccount`, `server/routers/auth.ts`                                           | Erasure starts from it, moved into a shared `lib/` function, and adds what it leaves behind (listed below).                                                     |
| Anonymisation of rejected applications after a set period                                                | `runApplicationsAnonymisationJob`, `jobs/applications.ts`                           | Same tombstone shape.                                                                                                                                           |
| Global admin, held only by the confirmed addresses in `ADMIN_EMAILS`                                     | `adminProcedure`, `server/procedures.ts`; `isSuperAdmin`, `lib/auth.ts`             | The base check for access, see [Access](#access).                                                                                                               |
| Backups kept for 31 days                                                                                 | `app/privacy/page.tsx`, the `backup` service in `docs/railway.md`                   | Re-applying an erasure only matters for restores of backups up to 31 days old.                                                                                  |

Self-service deletion leaves these behind, and erasure must cover them:

- `Volunteer.applicationMessage`, `applicationAdminNotes`, `applicationApplicantNotes`,
  `suspensionReason`, `contactPreference` and `timeZone` stay on the tombstone.
- `DeletionRequest.volunteerEmail` keeps the address in plain text, which defeats the deletion it
  records.
- `sendAccountDeletionNotifications` writes "_name_ has deleted their account" into other
  people's notifications, so the name outlives the account.
- Admin notes about the person, their direct messages, call responses, contact requests,
  invites sent to their address, `BugReport.reporterEmail`, `AnonymisedEmail` and
  `RejectedApplication` rows, account-merge conflict values, and any merged-away account under the
  same address all remain.

The first three are bugs in self-service deletion today and get their own small fix (PR 0 in
[Plan](#plan)), whatever happens to the rest of this spec.

## Data model

Three new tables. None holds an address, a name or free text about the person.

```prisma
/// One erasure request (GDPR Article 17), and our record of how it was answered.
model ErasureRequest {
  id          Int       @id @default(autoincrement())
  receivedAt  DateTime  @map("received_at")
  /// One calendar month after receivedAt (Article 12(3)).
  replyDueAt  DateTime  @map("reply_due_at")
  /// Set when the deadline is extended by up to two more months; the reason is kept in extensionReason.
  extendedTo  DateTime? @map("extended_to")
  extensionReason String? @map("extension_reason")
  /// Set when the request is refused under Article 17(3); every per-service result still records what was done.
  refusalReason String? @map("refusal_reason")
  /// How the handler confirmed the requester controls the identifiers; Erase stays disabled until set.
  identityCheck   IdentityCheck? @map("identity_check")
  identityCheckedAt DateTime?    @map("identity_checked_at")
  repliedAt   DateTime? @map("replied_at")
  createdById Int?      @map("created_by_id")
  createdAt   DateTime  @default(now()) @map("created_at")

  createdBy   Volunteer?          @relation(fields: [createdById], references: [id], onDelete: SetNull)
  identifiers ErasureIdentifier[]
  results     ErasureResult[]

  @@map("erasure_requests")
}

enum IdentityCheck {
  reply_from_address   // we wrote to the address and the requester answered from it
  signed_in            // asked from inside their Action Hub account, or Discord DM from that id
  other                // described in the identity_checked event, without personal data
}

enum ErasureIdentifierKind {
  email
  discord_id
}

/// One identifier a request covers, as a keyed hash. Every row is on the suppression list
/// that the re-apply commands erase after a restore.
model ErasureIdentifier {
  id        Int                   @id @default(autoincrement())
  requestId Int                   @map("request_id")
  kind      ErasureIdentifierKind
  hash      String
  /// Which key made `hash` (see Hash key); lets a rotated key's rows still be matched.
  keyId     String                @map("key_id")
  /// The unkeyed SHA-256 of an address (`hashEmail`), which `AnonymisedEmail` and
  /// `RejectedApplication` are keyed by. Null for a Discord id, and cleared once Action Hub's
  /// backups from before its erasure have expired (see Re-apply).
  legacyHash String?              @map("legacy_hash")
  request   ErasureRequest        @relation(fields: [requestId], references: [id], onDelete: Cascade)

  @@unique([requestId, kind, hash])
  @@index([kind, hash])
  @@map("erasure_identifiers")
}

enum ErasureOutcome {
  erased        // found and erased
  nothing_held  // looked, found nothing
  kept          // some or all kept, with keptReason and keptFor
  not_checked   // not applicable, e.g. a service the person never used, with keptReason saying why
}

/// What one service did for one request.
model ErasureResult {
  id           Int            @id @default(autoincrement())
  requestId    Int            @map("request_id")
  /// A key of ERASURE_SERVICES (lib/erasure-services.ts).
  service      String
  outcome      ErasureOutcome
  keptReason   String?        @map("kept_reason")
  keptFor      String?        @map("kept_for")
  /// Counts per table the panel erased, e.g. {"Volunteer": 1, "Message.from": 4}; never content.
  counts       Json?
  /// When this service's erasure finished: set by a panel, entered by the handler for a manual
  /// step. Re-apply for this service leaves records created after it alone. Null unless `erased`.
  erasedAt     DateTime?      @map("erased_at")
  recordedById Int?           @map("recorded_by_id")
  recordedAt   DateTime       @default(now()) @map("recorded_at")
  request      ErasureRequest @relation(fields: [requestId], references: [id], onDelete: Cascade)
  recordedBy   Volunteer?     @relation(fields: [recordedById], references: [id], onDelete: SetNull)

  @@unique([requestId, service])
  @@map("erasure_results")
}

/// Every change to a request, in order: the record of who did what and when. A result can be
/// recorded again (kept, then later erased); the event keeps the earlier one.
model ErasureEvent {
  id        Int            @id @default(autoincrement())
  requestId Int            @map("request_id")
  /// created, identity_checked, result_recorded, erased, extended, refused, replied, list_downloaded
  action    String
  /// What changed, e.g. {"service": "civicrm", "outcome": "kept"}; never an identifier or content.
  detail    Json?
  actorId   Int?           @map("actor_id")
  at        DateTime       @default(now())
  request   ErasureRequest @relation(fields: [requestId], references: [id], onDelete: Cascade)
  actor     Volunteer?     @relation(fields: [actorId], references: [id], onDelete: SetNull)

  @@index([requestId, at])
  @@map("erasure_events")
}
```

`ERASURE_SERVICES` in `lib/erasure-services.ts` lists every service a request goes through: its
label, whether it has a panel (`action_hub`, `pausebot`) or is a manual step, and the anchor of its
section in the playbook. It mirrors the playbook's sections: CiviCRM, Airtable, the mailing
lists, Substack, Luma, the payment and shop services, Google Workspace and its groups, ClickUp,
Notion, the email senders, Sentry and PostHog. The request page renders one row per entry, so
adding a service to the playbook means adding one line here.

The suppression list is every `ErasureIdentifier` row. There is no separate suppression table.

Free-text fields (`extensionReason`, `refusalReason`, `keptReason`, `keptFor`) carry a hint in
the form that they must not name the person or quote what they wrote.

The request row is the record of compliance and is kept after the reply. How long is an open
question (see [Decisions for Harry](#decisions-for-harry)).

Erasure is not an objection to future processing: someone who later signs up again with the same
address is a new member, and nothing on the suppression list stops it. Each service's
`ErasureResult.erasedAt` is what keeps that service's re-apply command off their new records.

## Hash key

- **Key**: `EMAIL_HASH_SECRET`, the key email suppression uses. Hashing is the same as
  `suppressionKey`: HMAC-SHA256 over the trimmed, lower-cased address, hex. A Discord user id is
  hashed as `discord:<id>` so it can never collide with an address.
- **Where it lives**: a Railway variable on `web` only (`cron` never hashes an identifier), and
  Psono, where the restore operator reads it for the re-apply commands. `lib/env.ts` requires it
  only when `EMAIL_PROVIDER=ses`, and `docs/railway.md` still lists it as a step before the SES
  cutover, so PR 1 can't assume it is set: setting it on `web` (with the value generated and
  stored in Psono first) is a precondition of merging PR 1. The standby on Render takes
  production's value, which `docs/standby-render.md`'s variable table gains; the rehearsal leaves
  it empty, so erasure pages there refuse, which is fine.
- **Never on a command line**: PauseBot and CiviCRM never hold it at run time. Every re-apply
  command reads it from an env file the operator supplies or from standard input, never from an
  argument, so it stays out of shell history and the process list.
- **Without it**: every erasure page and command refuses with "EMAIL_HASH_SECRET is not set".
- **`keyId`**: the first 8 hex characters of HMAC(key, `"erasure-key-id"`), stored on each row, so a
  list file says which key it needs and a command given the wrong key says so instead of matching
  nothing.
- **Rotation**: only if the key is thought to have leaked. A keyed hash can't be recomputed without
  the original identifier, so the old key is kept, for matching only, alongside the new one.
  Matching tries each key whose `keyId` appears on the list. Building that (a
  `EMAIL_HASH_SECRET_RETIRED` variable) waits until a rotation actually happens; the `keyId`
  column is what makes it possible later. Rotating also orphans every `email_suppressions` row,
  which needs its own plan at that time.

Reusing the suppression key keeps one secret instead of two. The cost is that a restore operator
who has the key for re-apply could also test addresses against `email_suppressions`; both lists are
hashed addresses of the same sensitivity, and the same few people hold Psono access.

## Access

The pages and procedures are for Harry and anyone named as a GDPR handler, nobody else.

Action Hub's existing top role, global admin, is held by the confirmed addresses in
`ADMIN_EMAILS`. If that list is only Harry, it fits as it is: the procedures use
`adminProcedure`. If it holds people who should not handle erasures, add
`GDPR_HANDLER_EMAILS` (a subset of `ADMIN_EMAILS`, checked the same way as `isSuperAdmin`) and a
`gdprHandlerProcedure` on top of `adminProcedure`. An env var rather than a column, because
granting erasure power should need Railway access, not just an admin's click. Which of the two
is a [decision for Harry](#decisions-for-harry).

Either way:

- Chapter leads, deputies and coordinators never see the pages or the sidebar link.
- "Viewing as a volunteer" mode is refused, as `adminProcedure` already does.
- API tokens (the MCP server) can't reach these procedures: tokens are accepted only by
  `server/mcp.ts` with named scopes, and no erasure scope is added.

**Identity check.** Erasure can't be undone, and anyone can email a request naming someone
else's address. Before either panel's **Erase** is enabled, the handler records how they
confirmed the requester controls each identifier (`identityCheck`): usually by writing to the
address and getting a reply from it, or a request made while signed in to that account or by
Discord DM from that id. The playbook says how to ask. A request without one can still be
logged, looked up and refused; it can't erase.

## What "erase" means in Action Hub

The person's account row is kept as a tombstone, because over eighty relations point at
`Volunteer`, many with `onDelete: Cascade`. Deleting the row would delete projects, comments and
messages other people depend on, or fail on keys with no cascade. The tombstone holds nothing that
identifies anyone: the name becomes `[Deleted User]` and every other personal column is null,
which is what self-service deletion and the rejected-application job already do.

Everything else follows one rule per link, kept in a new map beside the export's in
`lib/data-export.ts` (or `lib/data-erasure.ts` importing `userLinks`):

```ts
export type ErasureTreatment =
  | 'delete' // the row is about them or only theirs: delete it
  | 'scrub' // shared row: null or redact the named columns, keep the row
  | 'detach' // shared row: keep it, pointing at the tombstone
export const ERASURE: Readonly<
  Record<string, { treatment: ErasureTreatment; columns?: string[]; why?: string }>
>
```

A test fails when a link in `userLinks` is missing from `ERASURE` or names a link no longer in
the schema, exactly as `classificationProblems` does for the export. Adding a table that points at
a person then means deciding both how it is exported and how it is erased.

How the main groups are treated:

| Rows                                                                                                                                                                                                | Treatment                                                  | Why                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Their account (`Volunteer`)                                                                                                                                                                         | scrub every personal column, set `deletedAt`               | tombstone; keeps foreign keys valid                                                             |
| Any other account under the same address (merged-away, earlier deleted)                                                                                                                             | the same                                                   | same person                                                                                     |
| Sessions, API tokens, password and verification tokens, notification preferences, notifications and digests addressed to them, skills, endorsements of them, profile picture, onboarding membership | delete                                                     | only theirs                                                                                     |
| Admin notes about them, their application and its notes, `RejectedApplication`, `AnonymisedEmail`, `EmailSuppression` under their address                                                           | delete                                                     | about them                                                                                      |
| Invites sent to their address (`AdminInvite.email`, `TeamInvite.email`), contact requests, call responses and dismissals, interest in work items, team join requests, chapter transfer requests     | delete                                                     | about them, of no use to others once they are gone                                              |
| `ExperimentalOutreachParticipant` and `ExperimentalJournalist` rows under the address                                                                                                               | delete                                                     | the outreach tool's own record of them; a journalist can make a request too                     |
| Direct messages they sent                                                                                                                                                                           | scrub `subject` and `message` to `[removed]`, keep the row | the thread stays readable for the other person; their words go                                  |
| Direct messages they received                                                                                                                                                                       | detach                                                     | the sender's words, not theirs                                                                  |
| Work items, comments, events, dependencies, templates, calls they sent, bug reports they filed                                                                                                      | detach                                                     | shared work record; only the author link identifies them, and it now points at `[Deleted User]` |
| `BugReport.reporterEmail`, `DeletionRequest.volunteerEmail`, `OnboardingCall.lumaHostEmail`                                                                                                         | scrub                                                      | an address in a shared row                                                                      |
| `AccountMerge.conflicts` for merges involving them                                                                                                                                                  | scrub                                                      | holds their old profile values                                                                  |
| Audit events (`ChapterAuditEvent`) where they are actor or target                                                                                                                                   | detach, and scrub `details.reason`                         | the record of what staff did stays; it no longer identifies them                                |
| Staff decisions they made about others (`reviewedBy`, `appointedBy`, `decidedBy`)                                                                                                                   | detach                                                     | the other person's record                                                                       |

Content they wrote in shared spaces (comments, work item descriptions, call text) is detached,
not deleted. If the text itself talks about them, the handler edits it through the normal UI; the
panel shows how many such rows exist so the handler can decide. Automatic redaction of shared text
is out of scope.

Mentions of their name in other people's rows (notifications like "_name_ commented", event
details) can't be found reliably by matching a name. The panel lists the count of
notifications and events that mention the name as typed by the handler, read-only, for the handler
to review. Fixing the deletion notification (PR 0) stops the most common one being written.

The erasure is two functions. `eraseVolunteerData` does the database treatment above, and
nothing else; the re-apply command calls only this. `eraseVolunteer` calls it and then runs the
side effects, as for self-service deletion minus the name: leads are told "a member's account
was erased" and which tasks need a new assignee; their chapter or coordinator role ends; their
invites are withdrawn; open calls close. Re-apply sends no email and writes no notification.

Every account under the address is erased, confirmed or not, but only once the request's identity
check is recorded (see [Access](#access)).

Outside the database, and so written into the reply rather than erased:

- **Backups**: nightly, kept 31 days, then deleted. Pre-deploy dumps on the web volume: one week.
  A restore within that window is followed by the re-apply command.
- **Logs**: Railway keeps service logs for its own retention period. Action Hub's log lines leave
  addresses out, except the stub and not-configured email transports, which run only where no
  provider is set (development and previews).
- **Previews and local copies**: built by `seed-preview` and `fetch-prod-db` through
  `anonymise-db`, which replaces every address and name, so they hold nothing to erase.
- **Email already sent**: in recipients' mailboxes and the email provider's logs; the playbook
  covers the providers.

## PauseBot

PauseBot holds no email address. Its tables key people by Discord user id: `discord_members`
(username, nickname, roles, join and leave dates), `message_log` and `message_edits` (every
server message for 30 days), `log_posts` (the bot's mod-log posts quoting deleted messages, in
Discord), and `server_snapshots` (daily server structure, kept 30 days, including each member's id,
nickname and roles, bans, and per-member permission overwrites). It already prunes messages, snapshots and log posts after
30 days (`db.prune`, `RETENTION_DAYS`).
`discord_members` has no retention and keeps a row after the member leaves. Its nightly backups
(`pausebot-backup`) sit in B2 under Object Lock for 30 days, so they can't be erased early: the
reply says so, and a restore in that window is followed by re-apply.

So the PauseBot panel works from a Discord user id, not an address. The handler gets it from
the person (Discord shows it under Copy User ID), from the person's Action Hub
`discordHandle`, or from CiviCRM's link to their Discord account, and adds it to the request as a
`discord_id` identifier.

**Recommendation: Action Hub calls two new PauseBot endpoints**, rather than a panel inside
PauseBot.

- `POST /gdpr/lookup` `{ "user_id": "<id>" }` returns counts per table, plus the member's
  current username for the handler to confirm it is the right person.
- `POST /gdpr/erase` `{ "user_id": "<id>", "before": "<iso time>" }` deletes the member row,
  their logged messages and edits, the bot's log posts that quote them (in Discord), and removes
  their entries from snapshots' member list, bans and overwrites. Returns counts. The database
  changes run in one transaction; the Discord log posts are deleted only after it commits, and a
  post that fails to delete is reported in the counts (it expires with the 30-day prune anyway).
- Both take a bearer token, `GDPR_SECRET`, new on both sides (in Action Hub as
  `PAUSEBOT_GDPR_SECRET`, alongside the bot's URL as `PAUSEBOT_URL`). PauseBot already keeps one
  secret per power (`WEBHOOK_SECRET` grants roles, `STATS_SECRET` reads stats), so erasure gets
  its own rather than reusing either.
- Neither logs the user id. Both refuse when `DEVELOPER_MODE` is on, as the role webhook does.

Why this over a slash command in PauseBot: the brief's one pattern (enter, see matches, erase,
record) stays on one page, the result lands on the request row without retyping, and the
Discord side needs no new staff-only command with its own permission model. The cost is a new
destructive endpoint on the bot's public port and two new variables. A leaked secret could erase
member records and the message log, which the bot rebuilds from Discord (`/sync_recent`) and which
expire in 30 days anyway, so the damage is bounded. If Harry prefers no new endpoint, the
fallback is a `/gdpr_erase` slash command limited to named Discord user ids, with the handler
recording the counts on the request by hand.

Messages in Discord itself, and the member's Discord account, are Discord's: the playbook covers
them.

## CiviCRM

CiviCRM is a third-party product, so it gets no panel: the playbook covers finding and erasing a
contact. A contact with contributions is anonymised rather than deleted, because the financial
record must be kept. PauseAI backs CiviCRM up itself, so it needs a re-apply command, built in
the `pauseai-civicrm` repo to the interface below, which anonymises the same way.

## Re-apply after a restore

A restore brings back whatever the backup held, including people erased since. Each database
PauseAI backs up gets a command that erases everyone on the suppression list again.

### The list file

The request page has a **Download suppression list** button (handlers only), and Action Hub has
`npm run erasure-list -- --out <file>` for when the web app is down but its database is up.
Both write:

```json
{
  "version": 1,
  "generatedAt": "2026-12-21T10:00:00Z",
  "entries": [
    {
      "kind": "email",
      "keyId": "1a2b3c4d",
      "hash": "<64 hex>",
      "legacyHash": "<64 hex>",
      "erasedAt": { "action_hub": "2026-12-22T09:00:00Z", "civicrm": "2026-12-24T15:00:00Z" }
    },
    {
      "kind": "discord_id",
      "keyId": "1a2b3c4d",
      "hash": "<64 hex>",
      "erasedAt": { "pausebot": "2026-12-22T09:05:00Z" }
    }
  ]
}
```

`erasedAt` holds, per service, the `erasedAt` of that service's `erased` result. A service
missing from it has not erased this person yet (still to do, or `nothing_held`, `kept`,
`not_checked`), so that service's command skips the entry and counts it as pending; the request
page is where it gets done.

`legacyHash` is there because `AnonymisedEmail` and `RejectedApplication` (which holds a
rejected applicant's notes) are keyed by the unkeyed `hashEmail`, which can't be derived from the
keyed hash. An unkeyed hash can be checked against a list of guessed addresses, so it is kept only
as long as it is needed: a daily job, `erasure-housekeeping`, added to the existing runner
(`lib/cron-jobs.ts`, no new service or schedule), clears it 31 days after the Action Hub result's
`erasedAt`, when the last backup from before the erasure has expired. Moving those
two tables to the keyed hash would remove the need for it; that is an investment item, not part
of this work.

The file holds hashes only. It is still treated as personal data: kept on the operator's machine
for the restore and deleted after, never committed.

### The interface every command implements

- Takes the list file, the key (`EMAIL_HASH_SECRET`) from an env file or standard input, and the
  target database URL from a variable named for the restore (`RESTORE_DATABASE_URL` in Action
  Hub, as `restore-standby` uses). It never falls back to `DATABASE_URL`, so it can't run against
  whatever database the shell happens to point at; with no target it refuses.
- Refuses if the key's `keyId` matches none of the list's entries.
- Hashes every identifier the database holds (normalised as above) and erases each record whose
  hash is on the list and which was created on or before the entry's `erasedAt` for this service.
  A record with no creation time is erased. An entry without this service's `erasedAt` is skipped
  and counted as pending.
- Applies the same database treatment as the panel or playbook step, through the same code
  (`eraseVolunteerData` in Action Hub), not a second implementation. That treatment may be to
  anonymise rather than delete (CiviCRM contacts with contributions, Action Hub's tombstone).
- Runs none of the panel's side effects: no email, no notification, no Discord call. PauseBot's
  log posts in Discord are left to its 30-day prune.
- Idempotent: a second run erases nothing.
- Prints counts per table and nothing else; never an identifier, hash or name.
- `--dry-run` prints the counts without changing anything.
- Exits non-zero on any error, having changed nothing (one transaction).

### Per database

| Database   | Command                                                                                                                                                     | Runbook step added to                                                               |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Action Hub | `npm run erasure-reapply -- --list <file> --env <file>` (`EMAIL_HASH_SECRET` and `RESTORE_DATABASE_URL` from the env file, the one `restore-standby` takes) | `docs/standby-render.md`, after the restore step; and any manual production restore |
| PauseBot   | `python -m jobs.erasure_reapply --list <file> --env <file>` (key and target database from the env file)                                                     | PauseBot's `docs/standby-render.md`, after "Restore the newest dump"                |
| CiviCRM    | a `cv` or WP-CLI command in `pauseai-civicrm`, same interface; matches contacts by every email they hold and by the Discord id field                        | its restore runbook                                                                 |

### Where the list comes from after a restore

The suppression list lives in Action Hub's database, so restoring Action Hub's own database
also restores an older list. Two cases:

- **Restoring PauseBot or CiviCRM**: Action Hub is up, so download the current list.
- **Restoring Action Hub**: take the list from the newest source available: production if it is
  still readable (a bad migration), otherwise the newest backup, which is the one being restored.
  Requests handled after that backup are lost from the log too. The runbook step says to check the
  mailbox requests arrive at for erasures replied to since the backup's time and redo them by hand.

That gap is up to a day, for something that happens a few times a year, and every erasure is
already in the mailbox thread. A copy of the list outside the database (an object in the backup
bucket written on each erasure) would close it, at the cost of giving the web service write access
to the bucket. Not proposed unless Harry wants it.

## UI flow

All pages under `/admin/gdpr`, linked from the admin sidebar's staff-only section for handlers
only.

1. **List** (`/admin/gdpr`): open requests first, each with its number, received date, due date
   (red when under a week, overdue in bold), and how many services have a result. Closed ones
   below. A search box takes an address, which the server hashes to find the requests that hold
   it; nothing typed is stored.
2. **New request** (`/admin/gdpr/new`): received date (defaults to today; the due date is shown
   as it will be stored), one or more email addresses, and optionally Discord user ids. On save
   the server hashes them and drops the plain values. The form says why: "Addresses are stored
   only as keyed hashes; keep the correspondence in the mailbox it came to."
3. **Request page** (`/admin/gdpr/[id]`): a row per service in `ERASURE_SERVICES`.
   - **Action Hub panel**: the handler types the address again. If it doesn't hash to one of
     the request's identifiers, the panel says so and does nothing. Otherwise it shows the
     matching accounts (id, created date, `[Deleted User]` already or not, never the name), then
     counts per link grouped by treatment (delete, scrub, detach), and the count of rows
     mentioning the name if the handler types one. **Erase** is disabled until the identity check
     is recorded; it asks the handler to type `ERASE`, runs the database treatment in one
     transaction and the side effects after it commits, and records an `erased` result with the
     counts and `erasedAt`. When nothing matches, **Record nothing held** records `nothing_held`.
   - **PauseBot panel**: the same steps with a Discord user id, via `/gdpr/lookup` and
     `/gdpr/erase`. If PauseBot can't be reached, the panel says so and nothing is recorded.
   - **Every other service**: a link to its playbook section and an outcome picker (erased,
     nothing held, kept, not checked); erased asks when it was done (default now, which becomes
     the service's `erasedAt`), kept and not checked require a reason and a period.
   - **Identity check**: how the requester was confirmed (see [Access](#access)).
   - **Deadline**: extend (up to two months from the original due date, with a reason), or refuse
     (with the Article 17(3) ground).
   - **Reply sent**: a date. The request closes once every service has a result and the reply
     date is set; until then the list shows it open.
   - **Download suppression list**, as above.

Every write, including a result recorded again and a list download, adds an `ErasureEvent` (who,
when, what), shown as the request's history. No email is sent by any of this: the reply
goes from the mailbox the request came to, by hand, following the playbook.

## Tests

- **Classification**: `ERASURE` covers every link `userLinks` finds, names no stale link, and
  names only columns that exist, in the same shape as the export's test.
- **No trace**: a router test seeds one volunteer who touches every link (a fixture built from
  `userLinks`, so a new link without a fixture fails), erases them, then scans every text, varchar
  and jsonb column in the database (`information_schema.columns`) for their address and name. It
  finds neither. The same scan runs after creating a request, proving the plain address is never
  stored.
- **Others untouched**: in the same seed, another volunteer's project, comments and messages to
  the erased person survive, pointing at the tombstone.
- **Access**: a global admin who is not a handler (if `GDPR_HANDLER_EMAILS` is chosen), a chapter
  lead, a deputy, a coordinator, an admin viewing as a volunteer, and an unauthenticated caller
  are each refused by every procedure.
- **Panel guard**: an address that doesn't match the request's identifiers erases nothing, and
  Erase is refused while the identity check is unrecorded.
- **History**: recording a result twice keeps both in `ErasureEvent`.
- **Re-apply**: erase someone, restore the pre-erasure rows (insert them back), including a
  `RejectedApplication` and `AnonymisedEmail`, run the command: no trace, and a second run
  reports zero. No email or notification is sent. A record created after that service's
  `erasedAt` under the same address survives; an entry with no `erasedAt` for the service is
  skipped and counted pending. A list made with another key is refused, as is a run with no
  `RESTORE_DATABASE_URL` even when `DATABASE_URL` is set. `--dry-run` changes nothing.
- **Legacy hash expiry**: `erasure-housekeeping` clears `legacyHash` 31 days after the Action Hub
  erasure and not before.
- **PauseBot client**: an explicit seam (`setPauseBotClient`) with `test/fakes/pausebot.ts`;
  tests assert the request the client was given and cover unreachable, refused and wrong-member
  answers. The real client is tested against a local HTTP server.
- **PauseBot side** (its repo, pytest): auth on both endpoints, `DEVELOPER_MODE` refusal, lookup
  and erase counts, snapshot entries removed, the re-apply job.
- **e2e** (`e2e/tests/NN-gdpr-erasure.spec.ts`): a handler logs a request, erases a seeded
  volunteer through the Action Hub panel, records a manual service and the reply date, and the
  request closes; a non-handler is turned away from `/admin/gdpr`. Snapshots of the request page
  open and of the erase confirmation.

## Plan

Small PRs, each usable on its own. The current request (received 20 Dec 2026, due 20 Jan 2027)
is handled by hand from the playbook while they land.

Until PR 1 is merged, the interim record is the request's thread in the mailbox it came to, plus a
note kept in that thread (an unsent draft) with the received date, the
due date, each service's outcome with any kept reason and period, and the reply date. It names no
one beyond what the thread already holds. Once PR 1 is in, the handler enters it as a request
(the address is hashed on entry) and records the same outcomes, which makes the log complete from
the first request.

| PR  | Repo            | What                                                                                                                                                                                                                                                                | Risk                 |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| 0   | action-hub      | Self-service deletion: stop storing `DeletionRequest.volunteerEmail` (and null the existing ones in the migration), leave the name out of the impact notification, scrub the Volunteer columns it misses                                                            | high (personal data) |
| 1   | action-hub      | Schema, access, identity check, request log pages and history, manual service rows, reply date, suppression list download. No erasure yet. Needs `EMAIL_HASH_SECRET` set on `web` first                                                                             | medium               |
| 2   | action-hub      | `ERASURE` classification and its test; `eraseVolunteerData` and `eraseVolunteer` in `lib/` with the no-trace test; self-service deletion and the rejected-application job call them where they overlap; `legacyHash` expiry as the `erasure-housekeeping` daily job | high                 |
| 3   | action-hub      | Action Hub panel on the request page                                                                                                                                                                                                                                | high                 |
| 4   | action-hub      | `erasure-list` and `erasure-reapply` commands, runbook step in `docs/standby-render.md`                                                                                                                                                                             | high                 |
| 5   | PauseBot        | `/gdpr/lookup`, `/gdpr/erase`, `jobs/erasure_reapply`, runbook step                                                                                                                                                                                                 | high                 |
| 6   | action-hub      | PauseBot panel, `PAUSEBOT_URL` and `PAUSEBOT_GDPR_SECRET`                                                                                                                                                                                                           | medium               |
| 7   | pauseai-civicrm | Re-apply command to the interface above, runbook step                                                                                                                                                                                                               | high                 |

PRs 0 and 1 can go in parallel; 2 before 3 and 4; 5 before 6; 7 any time after the list format
in PR 1 is merged.

## Decisions for Harry

1. **Access**: is `ADMIN_EMAILS` only you (use `adminProcedure`), or should handlers be a
   separate `GDPR_HANDLER_EMAILS` list?
2. **PauseBot**: endpoints called from Action Hub (recommended), or a slash command inside
   PauseBot?
3. **How long request rows are kept**: they are the compliance record. Suggest six years (the UK
   limitation period for claims), after which `erasure-housekeeping` deletes the request, its identifiers
   and results. Identifiers could instead be dropped once the longest backup retention has passed
   (31 days for Action Hub), keeping only the counts and outcomes, which is less data but means an
   address can no longer be looked up against the log.
4. **Shared text**: detach (recommended) or also redact comments and descriptions they wrote?
5. **List outside the database**: accept the up-to-a-day gap after an Action Hub restore, or
   mirror the list to the backup bucket?
6. **Provider suppression lists**: SES and MailerSend keep a suppressed address for good, in
   plain text, and Action Hub's own `EmailSuppression` keeps it as a keyed hash. Keeping an entry
   is what stops us emailing the person again, so it is justified when they have also asked not
   to be contacted, and not otherwise. Suggest: the reply asks, or the request says so; the
   handler then keeps all three (recorded as `kept`, reason "stops further email at their
   request", period "indefinite") or removes them all. Action Hub's `delete` for
   `EmailSuppression` above becomes conditional on that answer.
