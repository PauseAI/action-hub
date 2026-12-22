# GDPR erasure tooling (spec)

Status: reviewed, and revised to write to PauseAI's erasure register. Nothing here is built yet.

PauseAI keeps one erasure register (GDPR Article 17) for every system, designed in pauseai-civicrm
(#1707, #1709, #1716). Each request has an `ERA-<year>-<nnn>` reference, given out on the CRM
side. Each system writes its own result for a reference into its own bucket in Cloudflare R2 (EU),
and replays the register after a database restore. Request-level facts stay in the request's
thread in the privacy mailbox: when it was received, when it is due, how identity was checked,
and when we replied.

This spec covers Action Hub's part and PauseBot's:

- **Action Hub**: an admin page that finds and erases a person's data and writes Action Hub's
  register entry.
- **PauseBot**: an admin-only slash command that does the same in PauseBot.
- **Replay**: a command for each of the two that replays their entries after a restore.

The cross-service steps are in the
[playbook](https://github.com/PauseAI/infra/blob/gdpr-erasure-playbook/docs/gdpr-erasure-playbook.md)
in PauseAI/infra (`gdpr-erasure-playbook`, #221).

Requests will be rare, a few a year, so the aim is one consistent manual flow, not automation.

## What Action Hub already has

| Already in Action Hub                                                                                    | Where                                                                               | How this spec uses it                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A keyed email hash (HMAC-SHA256 with `EMAIL_HASH_SECRET`)                                                | `suppressionKey`, `lib/email-suppression.ts`                                        | The `Hash` in Action Hub's register entries. No new hashing secret.                                                                                             |
| A registry of every way a row points at a person, with a test that fails when a new link is unclassified | `userLinks`, `classificationProblems`, `lib/data-export.ts` (the Article 15 export) | "Find matches" walks the same links. Erasure adds one more classification next to `EXPORTED_LINKS` and `OMITTED_LINKS`, so a new table can't slip past erasure. |
| Self-service account deletion, which anonymises the account in place                                     | `deleteAccount`, `server/routers/auth.ts`                                           | Erasure starts from it, moved into a shared `lib/` function, and adds what it leaves behind (listed below).                                                     |
| Anonymisation of rejected applications after a set period                                                | `runApplicationsAnonymisationJob`, `jobs/applications.ts`                           | Same tombstone shape.                                                                                                                                           |
| Global admin, held only by the confirmed addresses in `ADMIN_EMAILS`                                     | `adminProcedure`, `server/procedures.ts`                                            | Access, see [Access](#access).                                                                                                                                  |
| An audit log of staff actions                                                                            | `ChapterAuditEvent`                                                                 | Records who wrote which register entry, see [Audit](#audit).                                                                                                    |
| The AWS SDK (for SES)                                                                                    | `@aws-sdk/client-sesv2`                                                             | Its S3 client, `@aws-sdk/client-s3`, talks to R2, which speaks the S3 API.                                                                                      |
| Daily jobs in the cron runner                                                                            | `lib/cron-jobs.ts`                                                                  | `erasure-housekeeping` clears identifiers, see [Clearing identifiers](#clearing-identifiers).                                                                   |
| Backups kept for 31 days                                                                                 | `app/privacy/page.tsx`, the `backup` service in `docs/railway.md`                   | Replay only matters for restores of backups up to 31 days old.                                                                                                  |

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

## The register entry

Action Hub writes one object per request to its own bucket, `pauseai-erasure-register-action-hub`
(EU jurisdiction), at `systems/action-hub/<ERA-ref>.json`. The register's schema is defined in
pauseai-civicrm; Action Hub keeps a copy of it in `lib/erasure-register.ts` (a zod schema). It
validates every object against that copy before writing, and writes nothing that fails.

```json
{
  "Format": 2,
  "Reference": "ERA-2027-004",
  "System": "action-hub",
  "Checked at": "2027-02-10T09:00:00Z",
  "Found": true,
  "Outcome": "erased",
  "Done": ["account anonymised", "messages removed", "admin notes deleted"],
  "Erased at": "2027-02-10T09:00:00Z",
  "Confirmed": true,
  "Identifiers": [
    {
      "Kind": "email",
      "Purpose": "restore",
      "Key id": "1a2b3c4d",
      "Hash": "<64 hex>",
      "Legacy hash": "<64 hex>",
      "Clear after": "2027-03-13"
    },
    {
      "Kind": "email",
      "Purpose": "block",
      "Key id": "1a2b3c4d",
      "Hash": "<64 hex>",
      "Clear after": null
    }
  ]
}
```

How Action Hub fills each field. The register's schema is the authority on what each field means;
where this list and the schema differ, the schema wins and the copy in `lib/erasure-register.ts`
follows it.

- **`Outcome`**: `erased` when the panel erased something. The tombstone and the detached shared
  work hold nothing that identifies the person, so Action Hub doesn't use `anonymised`. Otherwise
  `nothing held`, `kept` or `not checked`.
- **`Found`**: whether any account or row matched.
- **`Done`**: short labels from a fixed list in code, one per treatment group that touched
  something, such as "account anonymised" or "messages removed". A `not checked` entry gives its
  reason as a `Done` label from the same kind of list, such as "no Discord account linked in
  CiviCRM". Each label is at most 80
  characters and never about the person. The validator refuses any string containing `@`.
- **`Kept`** (only with `kept`): `What`, `Ground` (an Article 17(3) ground) and `Until`. `What`
  and `Ground` are picked from fixed lists in code, not typed. The validator applies the `@` and length checks to every
  string in the object, not only `Done`.
- **`Erased at`**: when the erasure transaction committed. It is the replay cutoff.
- **`Confirmed`**: the outcome is confirmed, as on CRM rows: the erasure completed and was
  checked. After the erasure commits, the panel looks the addresses up again; `Confirmed` is true
  only when that finds no account and no row left under them. For `nothing held` it is true once
  the lookup has run. For a manual erasure the handler ticks that they checked it. The identity
  check is not recorded here; see [Access](#access).
- **`Identifiers`**: only on an `erased` entry; other outcomes have none, as there is nothing to
  replay and nothing to block. Each address entered gets two, both `Kind: "email"` (the register
  allows `email` only on action-hub entries) with `Hash` = `suppressionKey(address)`:
  - `Purpose: "restore"`, for replay, with `Legacy hash`, the unkeyed `hashEmail(address)` that
    `AnonymisedEmail` and `RejectedApplication` are keyed by. `Clear after` is 35 days after
    `Erased at` (the register enforces it as `RESTORE_KEEP_DAYS`): past Action Hub's 31-day
    backups and CiviCRM's, which can live about 33. `Legacy hash` goes with it.
  - `Purpose: "block"`, the do-not-email block: the `Hash` alone, `Clear after: null`, kept until
    a fresh sign-up with consent rewrites the entry without it. See [Email block](#email-block).

The whole object is written each time. Recording a reference again replaces Action Hub's earlier
entry, with one exception: an `erased` entry is never replaced by another outcome, because that
would drop it from replay. Two writers rewrite it afterwards: `erasure-housekeeping`, removing a
`restore` identifier, and sign-up, removing a `block` identifier (see [Email block](#email-block)).
Every rewrite is a conditional put on the object's ETag (`If-Match`): on a conflict the writer
re-reads, reapplies its own removal and tries again, so neither undoes the other.
[Audit](#audit) keeps who wrote what.

**Never an erasure without its entry.** The finished entry (hashes, `Done`, `Erased at`) is built
inside the erasure's own transaction and saved there as a row of a small outbox table,
`ErasureRegisterPending` (reference, entry JSON, created at). After the commit it is written to R2
and the row deleted. If the write fails, the row stays: the page shows it as pending with **Write
again**, and `erasure-housekeeping` retries it daily. So a failed write, a closed tab or a crash
can't leave an erasure that replay doesn't know about. The row holds only what the entry holds,
and exists only until the write succeeds. No plain address, name or free text about the person
is ever written to the bucket.

**Credentials**: an R2 API token scoped to this one bucket (read and write), held by `web` as
four new variables:

- `ERASURE_REGISTER_ENDPOINT`
- `ERASURE_REGISTER_BUCKET`
- `ERASURE_REGISTER_ACCESS_KEY_ID`
- `ERASURE_REGISTER_SECRET_ACCESS_KEY`

They are new because Action Hub holds no storage credentials today: its backups are written by a
separate service. The restore operator gets a second, read-only token for the same bucket, kept in
Psono, as replay never writes. Without the variables, the page and the replay command refuse to
run.

## Hash key

- **Key**: `EMAIL_HASH_SECRET`, the key email suppression uses. Hashing is the same as
  `suppressionKey`: HMAC-SHA256 over the trimmed, lower-cased address, hex.
- **`Key id`**: the first 8 hex characters of HMAC(key, `"erasure-key-id"`). Replay refuses to run
  if any entry it would replay has a `Key id` matching none of the keys it was given (the key,
  and after a rotation the retired one), naming those references, so no entry is ever silently
  skipped.
- **Where it lives**: a Railway variable on `web` only (`cron` only triggers jobs that run in
  `web`), and Psono, where the restore operator reads it for replay.
  - `lib/env.ts` requires it only when `EMAIL_PROVIDER=ses`, and `docs/railway.md` still lists it
    as a step before the SES cutover. So setting it on `web` is a precondition of PR 1.
  - The Render standby takes production's value, which `docs/standby-render.md`'s variable table
    gains.
- **Never on a command line**: replay reads it from an env file or standard input, never from an
  argument, so it stays out of shell history and the process list.
- **Rotation**: only if the key is thought to have leaked. Replay keeps its rule above: for 35
  days after a rotation its env file also carries the retired key, as `restore` identifiers under
  it may still be live, and it refuses any entry matching neither key. Only the block needs the
  old key beyond that, because `block` identifiers have no end date. The old key is kept for
  matching blocks only, in a variable added at that time (`EMAIL_HASH_SECRET_RETIRED`). When an
  invite or sign-up matches a block under the old key, Action Hub has the address in hand and
  re-keys that block under the new key. Blocks never matched again stay under the leaked key,
  so whoever holds that key and the bucket could still test guessed addresses against them; that
  is accepted, as the bucket is private and the alternative is losing the blocks. Rotating also
  orphans every `email_suppressions` row, which needs its own plan at that time.

## Access

The page and its procedures use `adminProcedure`: global admins, who are the confirmed addresses
in `ADMIN_EMAILS`. A separate GDPR handler role is added only if there is ever a handler who should
not be a global admin.

- Chapter leads, deputies and coordinators never see the page or its sidebar link.
- "Viewing as a volunteer" mode is refused, as `adminProcedure` already does.
- API tokens (the MCP server) can't reach these procedures: tokens are accepted only by
  `server/mcp.ts` with named scopes, and no erasure scope is added.

**Identity check.** Erasure can't be undone, and anyone can email a request naming someone else's
address. The check itself happens in the request thread, usually by writing to the address and
getting a reply from it, as the playbook says, and it is recorded there, not in Action Hub or the
register. The panel's **Erase** stays disabled until the handler ticks that it was done; the tick
is a guard only and is never written.

## Audit

Each register write adds a `ChapterAuditEvent` with a new action, `ERASURE_RECORDED`:

- the admin who wrote it is the actor;
- `details` holds the reference and the outcome;
- there is no target volunteer, since linking the reference to the tombstone's id would tie the
  register to the person's shared work. The role-end events an erasure writes (chapter role,
  coordinator) are written without a target too. A global admin reading the log could still pair
  events by time and actor; the log is visible only to admins, who can already see the register.

This is Action Hub's record of who did what, alongside the register's own record.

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
| Admin notes about them, their application and its notes, `RejectedApplication`, `AnonymisedEmail`, `EmailSuppression` under their address (the register entry takes over blocking email)            | delete                                                     | about them                                                                                      |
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
nothing else; the replay command calls only this. `eraseVolunteer` calls it and then runs the
side effects, as for self-service deletion minus the name: leads are told "a member's account
was erased" and which tasks need a new assignee; their chapter or coordinator role ends; their
invites are withdrawn; open calls close. Replay sends no email and writes no notification.

Every account under the address is erased, confirmed or not, but only once the identity-check tick is given.

Outside the database, and so written into the reply rather than erased:

- **Backups**: nightly, kept 31 days, then deleted. Pre-deploy dumps on the web volume: one week.
  A restore within that window is followed by replay.
- **Logs**: Railway keeps service logs for its own retention period. Action Hub's log lines leave
  addresses out, except the stub and not-configured email transports, which run only where no
  provider is set (development and previews).
- **Previews and local copies**: built by `seed-preview` and `fetch-prod-db` through
  `anonymise-db`, which replaces every address and name, so they hold nothing to erase.
- **Email already sent**: in recipients' mailboxes and the email provider's logs; the playbook
  covers the providers.

## PauseBot

PauseBot holds no email address. Its tables key people by Discord user id:

- `discord_members`: username, nickname, roles, join and leave dates. No retention: the row is
  kept after the member leaves.
- `message_log` and `message_edits`: every server message, for 30 days.
- `log_posts`: the bot's mod-log posts in Discord that quote deleted messages.
- `server_snapshots`: daily server structure for 30 days, including each member's id, nickname and
  roles, bans, and per-member permission overwrites.

It already prunes messages, snapshots and log posts after 30 days (`db.prune`, `RETENTION_DAYS`).
Its nightly backups (`pausebot-backup`) sit in B2 under Object Lock for 30 days, so they can't be
erased early. The reply says so, and a restore in that window is followed by replay.

**Finding the Discord id.** Only through the person's CiviCRM member record, which holds the
Discord account they linked when they joined. If CiviCRM doesn't know them, PauseBot's entry is
`not checked`, and nothing in this design links their Discord account to their address. There is
no lookup by Action Hub's `discordHandle`, and we don't ask the person for their Discord id.

**Three admin-only slash commands**, limited to Discord's Administrator permission (not
`ALLOWED_EXPORT_ROLE_ID`). All are refused while `DEVELOPER_MODE` is on, answer only the caller,
and log neither the id nor the username.

- `/gdpr_lookup user_id:<id>` answers with counts per table and the member's current username, so
  the handler can confirm it is the right person.
- `/gdpr_erase reference:<ERA-ref> user_id:<id> identity_checked:true` runs the erasure. Without
  `identity_checked:true` (a guard, never written) it refuses and changes nothing; `user_id` is
  required. It sets `Confirmed` only when a lookup after the commit finds nothing left.
  - In one transaction, it deletes the member row, their logged messages and edits, and their
    entries in the snapshots' member lists, bans and overwrites.
  - After the commit, it deletes the bot's log posts that quote them in Discord. A post that fails
    to delete is counted; it expires with the 30-day prune.
  - It writes PauseBot's register entry, with `System: "pausebot"`, the `Done` labels, `Erased at`,
    and one identifier: `Kind: "discord_id"`, `Purpose: "restore"`, `Clear after` 35 days
    after `Erased at`. PauseBot writes no `block` identifier.
- `/gdpr_record reference:<ERA-ref> outcome:<not checked|nothing held>` writes an entry with no
  identifiers and touches no data: `not checked` (with `Done` "no Discord account linked in
  CiviCRM") when CiviCRM has no Discord link, `nothing held` when the lookup found nothing. Like Action Hub, it never replaces an `erased` entry.

Where PauseBot differs from Action Hub:

- **Bucket**: its own, `pauseai-erasure-register-pausebot`.
- **Hashing key**: its own, `ERASURE_HASH_SECRET`, used as HMAC-SHA256 over the id. It is
  separate from Action Hub's because PauseBot never needs to hash an address.
- **New variables**: the key, and the four R2 variables for its bucket. They are new because
  PauseBot holds no storage credentials and no hashing key today.
- **Same rules**: the schema copy, the validation, the outbox (a `register_pending` table, retried
  by the daily loop) and the 35-day `Clear after` all work as in Action Hub.

Messages in Discord itself, and the member's Discord account, are Discord's: the playbook covers
them.

## CiviCRM

CiviCRM's entries, its replay and the register's own retention are built in pauseai-civicrm. This
spec asks nothing more of it.

## Replay after a restore

A restore brings back whatever the backup held, including people erased since. The register lives
outside the databases it describes, so a restore can't roll it back.

`npm run erasure-replay -- --env <file>` (Action Hub) and `python -m jobs.erasure_replay --env
<file>` (PauseBot):

- **Inputs**: everything comes from the env file: the hashing key, the bucket's read credentials,
  and the target database as `RESTORE_DATABASE_URL`, the name `restore-standby` uses. It never
  falls back to `DATABASE_URL`, so it can't run against whatever database the shell happens to
  point at. With no target it refuses.
- **What it reads**: it lists its own bucket and refuses an object whose `Format` it doesn't know.
- **Which entries**: those whose `Outcome` is `erased` or `anonymised`, with `Erased at` set and a
  `restore` identifier still held. It uses `restore` identifiers only, never `block` ones. It refuses to run if any of them has another key's `Key id` (see
  [Hash key](#hash-key)).
- **Matching**: it matches each identifier against the restored database: `Hash` for addresses (or
  ids), and `Legacy hash` for `AnonymisedEmail` and `RejectedApplication`. It erases each matching
  record created on or before `Erased at`. A record with no creation time is erased.
- **Same code as the panel**: it runs the same database treatment (`eraseVolunteerData` in Action
  Hub), with none of the side effects: no email, no notification, no Discord call.
- **Safe to repeat**: idempotent, so a second run erases nothing. `--dry-run` prints the counts
  without changing anything.
- **Output**: counts per table, never an identifier, hash or name.
- **Failure**: it exits non-zero on any error, having changed nothing, because the whole run is one
  transaction.

The runbook steps go after the restore in Action Hub's `docs/standby-render.md` and PauseBot's
`docs/standby-render.md`, and into any manual production restore.

## Clearing identifiers

Restore-only identifiers exist only for replay, and replay only matters while a backup from before
the erasure exists. `erasure-housekeeping`, a daily job in Action Hub's existing cron runner,
lists the bucket. It rewrites each entry that has a `restore` identifier whose `Clear after` has
passed, removing that identifier (and with it `Legacy hash`) and keeping every other field, the
`block` identifier included. PauseBot's daily loop (`daily_snapshot_and_prune`) does the same for
its bucket. PauseBot's entries carry only `Kind: "discord_id"`, `Purpose: "restore"` identifiers, so clearing removes the only trace of the person's Discord
id 35 days after its erasure, the register's fixed `RESTORE_KEEP_DAYS`. PauseBot's backups are
locked for 30.

## Email block

Erasure includes the marketing preference. Every plain-text copy of the address goes, including
the entries in SES's and MailerSend's suppression lists (a playbook step) and Action Hub's own
`EmailSuppression` rows.

The address must also not be added back for email, with no end date. Action Hub's `erased` entry
keeps a `block` identifier for that:

- An admin invite, a team invite, a chapter transfer invite or any import into Action Hub to an
  address matching a `block` identifier's `Hash` is refused, with a message that doesn't say why.
- A fresh sign-up with explicit consent is allowed, and lifts the block once the new account's
  address is confirmed (the link in the verification email clicked), not at sign-up: anyone can
  sign up with someone else's address, and an unconfirmed sign-up must not lift a block. On
  confirmation, Action Hub removes every `block` identifier whose `Hash` matches that address,
  across all its entries, and leaves other addresses' blocks alone.
  - The `restore` identifier stays until its own `Clear after`, so a restore within 35 days of the
    erasure is still replayed; the new account is created after `Erased at`, so replay leaves it
    alone.
  - The lift goes through the same outbox as an erasure (`ErasureRegisterPending`, retried by
    **Write again** and `erasure-housekeeping`), so an R2 outage at confirmation delays the lift
    but never loses it. Confirmation itself never waits on R2.
- **The block is Action Hub's alone.** It is keyed with `EMAIL_HASH_SECRET`, which the CRM doesn't
  hold, so a CRM import can't check it. The CRM's own block is its tombstone of the contact; the
  mailing tools fed from the CRM are covered by the playbook.
- Action Hub reads its entries through a process-wide cache, refreshed every ten minutes and
  updated at once by the process that makes a write. Another `web` instance can lag by up to ten
  minutes, so an invite also checks R2 directly for a block on the one address being invited when
  the cache is older than a minute; that check is a single read of the entries it already lists.
- If a refresh fails, the last good copy stays in use. Only when no copy has ever loaded (a cold
  start during an R2 outage) does the check fail open: the invite goes ahead and an error is
  logged. Failing closed would stop every invite across Action Hub for the length of an outage, to
  guard against the rare case of someone inviting an erased address in that window.

The reply to the person says (Harry's wording): "We've kept only a scrambled form of your email
address, so we never add you again by mistake. If you sign up again yourself, it's removed."

That is true from day 35. Before then the `restore` identifier also holds the unkeyed
`Legacy hash`, and the backups still hold the plain address; signing up again removes only the
block. A suggested second sentence for Harry to approve: "A second scrambled copy, used only to
keep your data erased if we ever restore a backup, is deleted after 35 days, together with those
backups."

## UI flow

One page, `/admin/gdpr`, linked from the admin sidebar's staff-only section.

1. **Entries**: Action Hub's register entries, read from the bucket: reference, outcome, `Checked
at`, `Erased at`, whether restore identifiers are still held, and whether a block is in place. Nothing about the person.
2. **Record a request**:
   - The handler enters the reference (`ERA-<year>-<nnn>`, checked for shape) and each address
     twice; the page refuses when the two differ. They tick that identity was confirmed in the
     thread. The addresses are never stored.
   - **Look up** shows the matching accounts (id, created date, display name and a masked
     address, `[Deleted User]` already or not) and counts per link, grouped by treatment (delete,
     scrub, detach). The name and masked address are shown so the handler can check them against
     the thread before erasing; they are never written anywhere. It also
     counts the rows mentioning the name, if the handler types one.
   - **Erase** asks the handler to type `ERASE`. It runs the database treatment in one
     transaction (with the entry saved to the outbox) and the side effects after the commit, then
     writes the `erased` entry.
   - When nothing matches, **Record nothing held** writes `nothing held`.
   - **Keep** and **Not checked** write those outcomes, with the `Kept` fields or the reason.

   - **Record a manual erasure**: for an erasure done by hand before Erase existed. The handler
     enters the address twice and the time it was done, and the page writes an `erased` entry
     with identifiers and that `Erased at`, so replay covers it.
   - **Pending writes**: entries in the outbox not yet written, each with **Write again**.

No email is sent by any of this. The reply goes from the privacy mailbox, by hand.

## Tests

- **Classification**: `ERASURE` covers every link `userLinks` finds, names no stale link, and names
  only columns that exist, in the same shape as the export's test.
- **No trace**: a router test seeds one volunteer who touches every link. The fixture is built from
  `userLinks`, so a new link without a fixture fails. It erases them, then scans every text,
  varchar and jsonb column in the database (`information_schema.columns`) for their address and
  name, and finds neither. The same check runs on every object written to the fake bucket.
- **Others untouched**: in the same seed, another volunteer's project, comments and messages to
  the erased person survive, pointing at the tombstone.
- **Register writes**: the client is a seam (`setErasureRegister`, `test/fakes/erasure-register.ts`,
  an in-memory bucket).
  - Every written object passes the schema copy.
  - A `Done` label with `@` or over 80 characters, an unknown outcome, or a missing field is
    refused, and nothing is written.
  - A failed write after an erasure leaves the outbox row, which **Write again** and
    `erasure-housekeeping` both write; a crash between commit and write loses nothing.
  - Recording a reference again replaces the object and adds an audit event, but an `erased`
    entry is never replaced by another outcome.
  - Only an `erased` entry carries identifiers, `Kind` `email` only. When first written it has
    one `restore` and one `block` per address; after housekeeping or a lift it may have either
    or none, and the validator accepts that. It refuses `discord_id` on an action-hub entry and a
    `block` identifier with a `Clear after` date.
  - Housekeeping and a lift racing on the same entry both take effect (conditional puts).
  - `Confirmed` is true only when the lookup after the erasure finds nothing left; the identity
    tick is never written.
- **Access**: a chapter lead, a deputy, a coordinator, an admin viewing as a volunteer and an
  unauthenticated caller are each refused by every procedure.
- **Panel guard**: Erase is refused without the identity-check tick, and when the two copies of an address
  differ.
- **Replay**: erase someone, then insert the pre-erasure rows back, including a
  `RejectedApplication` and an `AnonymisedEmail`, and run the command.
  - No trace is left, and a second run reports zero.
  - No email or notification is sent.
  - A record created after `Erased at` under the same address survives.
  - It refuses an entry in an unknown `Format`, an entry under another key's `Key id`, and a run
    without
    `RESTORE_DATABASE_URL` even when `DATABASE_URL` is set.
  - `--dry-run` changes nothing.
- **Housekeeping**: `erasure-housekeeping` removes a `restore` identifier (and its `Legacy hash`)
  after its `Clear after` and not before, leaving every other field and the `block` identifier.
- **Email block** (PR 5):
  - An invite to an address matching a `block` identifier is refused; an `erased` entry without
    one (lifted) lets it through, as do other outcomes.
  - An erasure blocks at once on the writing process, and within a minute on another, via the
    direct check.
  - A failed refresh keeps the last good copy; a cold start with R2 down lets the invite through
    and logs an error.
  - An unconfirmed sign-up leaves the block in place. Confirming the address removes the matching
    `block` identifiers in every entry and no others, and the `restore` identifier still replays a
    restore within 35 days.
  - A lift that fails to write stays in the outbox and is written later.
  - Matching a block under a retired key re-keys it.
- **PauseBot side** (its repo, pytest):
  - every command is refused without Administrator and under `DEVELOPER_MODE`, and `/gdpr_erase`
    without `identity_checked:true` or `user_id`;
  - `/gdpr_record` never replaces an `erased` entry;
  - lookup and erase counts are right, and snapshot entries are removed;
  - nothing is logged;
  - the entry validates;
  - replay and clearing work.
- **e2e** (`e2e/tests/NN-gdpr-erasure.spec.ts`), against the fake bucket:
  - an admin enters a reference and an address, erases a seeded volunteer, and sees the entry
    listed;
  - a chapter lead is turned away from `/admin/gdpr`;
  - snapshots of the lookup and of the erase confirmation.

## Plan

Small PRs, each usable on its own. Requests that arrive before PR 3 lands are handled by hand from
the playbook. Once PR 1 lands, each one handled by hand in Action Hub is recorded with **Record a
manual erasure**, so replay covers it.

| PR  | Repo       | What                                                                                                                                                                                                                                                                                                              | Risk                 |
| --- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| 0   | action-hub | Self-service deletion: stop storing `DeletionRequest.volunteerEmail` (and null the existing ones in the migration), leave the name out of the impact notification, scrub the Volunteer columns it misses                                                                                                          | high (personal data) |
| 1   | action-hub | Register client (`@aws-sdk/client-s3`), the Format 2 schema copy, the fake, the four variables, the `ErasureRegisterPending` outbox, the `/admin/gdpr` page listing entries and recording `nothing held`, `kept`, `not checked` and manual erasures. Needs the bucket, its token and `EMAIL_HASH_SECRET` on `web` | medium               |
| 2   | action-hub | `ERASURE` classification and its test; `eraseVolunteerData` and `eraseVolunteer` in `lib/` with the no-trace test; self-service deletion and the rejected-application job call them where they overlap                                                                                                            | high                 |
| 3   | action-hub | Look up and Erase on the page, writing the `erased` entry; the `ERASURE_RECORDED` audit action                                                                                                                                                                                                                    | high                 |
| 4   | action-hub | `erasure-replay`, `erasure-housekeeping`, runbook step in `docs/standby-render.md`                                                                                                                                                                                                                                | high                 |
| 5   | action-hub | Email block on invites and imports into Action Hub, from the `block` identifier (`Clear after: null`); sign-up with consent rewrites the entry without it                                                                                                                                                         | medium               |
| 6   | PauseBot   | `/gdpr_lookup`, `/gdpr_erase` and `/gdpr_record` writing its entry, `jobs/erasure_replay`, clearing in the daily loop, runbook step                                                                                                                                                                               | high                 |

PRs 0, 1 and 6 can go in parallel. PR 2 comes before 3 and 4.

## Decisions

Settled by Harry:

1. **Access**: `adminProcedure` (`ADMIN_EMAILS`). A GDPR handler role only if a separate handler
   appears.
2. **PauseBot**: an admin-only slash command inside PauseBot. The Discord id comes only from
   CiviCRM.
3. **Record**: the erasure register, one bucket per system. No request log or suppression table
   in Action Hub; request-level facts stay in the privacy thread. Action Hub keeps only a
   short-lived outbox, so an erasure never lacks its entry.
4. **Shared text**: detached, not redacted.
5. **Restores**: each system replays its own entries from its bucket.
6. **Email**: erasure includes the marketing preference. Provider and Action Hub suppression
   entries go. The register entry's keyed email hash blocks the address being added back, with
   no end date, until a fresh sign-up with consent.
