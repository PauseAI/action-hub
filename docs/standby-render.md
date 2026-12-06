# Standby host on Render

If Railway goes down for longer than we can wait, Action Hub can run on Render, in Frankfurt.
Nothing exists on Render until it is needed: a failover, or a rehearsal of one, creates it from
the Blueprint [`render.yaml`](../render.yaml) in this repository, fills it from the newest
nightly backup and, at a real failover, moves `action.pauseai.info` to it. This page is the
runbook. It is written so a deputy can follow it alone; Harry decides when to fail over and
joins for the failback.

> [!WARNING]
> **A rehearsal must never be able to email members.** It runs on a real copy of members' data,
> so any email it sent would reach real people. In a rehearsal:
>
> - leave `RESEND_API_KEY` **empty**, and set `RAILWAY_ENVIRONMENT_NAME` to `rehearsal`, which
>   lets the app start without an email key. With no key the app logs each email as
>   `[EMAIL NOT CONFIGURED] Would send to ...` and drops it;
> - never add `EMAIL_PROVIDER`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` or any other email
>   setting to the Render services;
> - leave `CRON_HEALTHCHECK_URL` empty, so production's healthcheck never hears from it;
> - don't touch DNS;
> - delete the standby on Render the same day (step R4).
>
> At a real failover the email key is set, and some members may get an email twice (a digest
> or reminder that Railway sent after the backup was taken). That is accepted.

## What the standby is

`render.yaml` declares three resources, all in Frankfurt:

| Render resource  | Railway counterpart | What it runs                                                                                                                   |
| ---------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `actionhub-web`  | `web`               | the same `Dockerfile`; start-up migrates the database, then starts Next. Health check `GET /api/health`                        |
| `actionhub-cron` | `Cron for digest`   | the same `Dockerfile.cron`, hourly at minute 0 (UTC): `trigger.mjs` POSTs to `/api/cron/daily`                                 |
| `actionhub-db`   | `Postgres`          | Postgres 18, 5 GB. Render keeps its own point-in-time recovery for paid databases, so no backup service runs during a failover |

The web service generates its own `CRON_SECRET`, and the cron service reads it from there, so
there is no secret to copy for it. It also means Railway's cron, if Railway comes back while
`action.pauseai.info` points at Render, is refused rather than running jobs twice (failover
step 8 then stops it altogether).

The database accepts no connections from the internet (`ipAllowList: []`). The restore and the
failback add the deputy's IP for as long as they need it.

`.railway/render.test.ts` checks that the Blueprint stays in step with `.railway/railway.ts`: same
Dockerfiles, health check, schedule, and the same variable names. **A variable added to
production on Railway has to be added to `render.yaml` as well**, or that test fails.

Costs run only while the resources exist: a web service (`1c-2g`), a cron job billed per second
of each run with a $1 monthly minimum, and a database (`0.5c-1g`, 5 GB).

## Before you start

You need:

- A Render account in PauseAI's Render workspace, with the Render GitHub app allowed to read
  `PauseAI/action-hub`.
- For a real failover, access to the `pauseai.info` zone in Cloudflare.
- Psono access to the entries below.
- A computer with Node 24 and a checkout of this repository's `main`, with `npm ci`, `psql`, and
  `pg_restore` 18 or newer: `pg_restore --version` says which. On a Mac, `npm run install:pg-tools`
  installs both; on Linux, install `postgresql-client-18` from https://www.postgresql.org/download/.

The values to enter, from Psono:

| Variable                        | Service | Failover                                                          | Rehearsal                                                |
| ------------------------------- | ------- | ----------------------------------------------------------------- | -------------------------------------------------------- |
| `RAILWAY_ENVIRONMENT_NAME`      | web     | `production`                                                      | `rehearsal`                                              |
| `APP_URL`                       | web     | `https://action.pauseai.info`                                     | the web service's `onrender.com` URL (step 3)            |
| `RESEND_API_KEY`                | web     | production's Resend key                                           | **empty**                                                |
| `FROM_EMAIL`                    | web     | production's                                                      | production's                                             |
| `REPLY_TO_EMAIL`                | web     | production's                                                      | production's                                             |
| `GOOGLE_CLIENT_ID`              | web     | production's                                                      | production's (Google sign-in won't work on onrender.com) |
| `ADMIN_EMAILS`                  | web     | production's                                                      | production's                                             |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | web     | production's                                                      | **empty**, so the rehearsal isn't counted                |
| `SENTRY_DSN`                    | web     | production's                                                      | **empty**, so the rehearsal reports nothing to Sentry    |
| `SENTRY_AUTH_TOKEN`             | web     | production's                                                      | **empty**                                                |
| `CRON_URL`                      | cron    | the web service's `onrender.com` URL + `/api/cron/daily` (step 3) | the same                                                 |
| `CRON_HEALTHCHECK_URL`          | cron    | production's healthchecks.io ping URL (step 3)                    | **empty**                                                |

`RAILWAY_ENVIRONMENT_NAME` is what the app reads to know it is the live deployment. Set to
`production`, the app refuses to start without its email key and the other production settings,
and the scripts that wipe or anonymise a database refuse to run against it. Set to anything else,
those checks are off.

For the restore (step 4) you also need, from Psono: the bucket's read-only key,
"actionhub-backup-read", and Action Hub's age identity, "Action Hub - Object Storage (R2, B2,
S3) Backup Encryption Key".

## Failover

Write down the time you start each step; it tells us how long a failover takes.

### 1. Create the services from the Blueprint

1. In the Render dashboard, **New > Blueprint**, pick `PauseAI/action-hub` and branch `main`.
   Name it "Action Hub standby".
2. Render reads `render.yaml` and asks for every variable marked `sync: false`. Enter the
   **Failover** column of the table above, but leave `CRON_URL` and `CRON_HEALTHCHECK_URL`
   empty for now.
3. Check the page lists exactly `actionhub-web`, `actionhub-cron` and `actionhub-db`, and that
   the workspace has none of them already. Render adds a suffix to a name the workspace already
   uses, and teardown deletes these three by name. If the page shows other names, stop.
4. **Apply.** Render creates the database, then builds and deploys the web service (about ten
   minutes; the build compiles the whole app). Its first start migrates the empty database.
5. **Rehearsal only:** on the Blueprint's **Settings**, turn **Auto Sync** off. With it on, any
   push to `main` re-applies `render.yaml`, which empties the database's **Access Control** list
   in the middle of a restore and recreates whatever teardown has already deleted.

Render only asks for these values when the Blueprint is created. To change one later, edit it on
the service's **Environment** page and pick **Save and deploy**: **Save only** leaves the running
service on the old values.

### 2. Hold the web service and the cron job

**Suspend** `actionhub-cron` as soon as it appears, without waiting for the web deploy. Until
step 3 it has no `CRON_URL`, so a run that slips in exits with
`CRON_URL is not set; not defaulting to production from Render` and calls nothing. Render may
send a failure notification for that run; it is expected.

Once `actionhub-web`'s first deploy shows **Live**, **Suspend** it too. Nobody can then sign up on
the empty standby, which would make the restore refuse it, and no job runs while the database is
being filled.

### 3. Point the cron job at the web service

Open `actionhub-web`. Its URL is at the top of the page, such as
`https://actionhub-web.onrender.com` (Render may add a suffix). On `actionhub-cron`'s
**Environment** page set `CRON_URL` to that URL followed by `/api/cron/daily`, set
`CRON_HEALTHCHECK_URL` (failover only), and **Save and deploy**.

From then on the cron job calls the web service directly, so it never depends on DNS, and never
reaches Railway's copy of the app if Railway comes back. Step 7 checks the run's log for the URL
it called.

### 4. Restore the newest backup

1. The database accepts no connections from the internet. On `actionhub-db`, **Access Control**,
   add your own IP address (the page offers it). Then **Connect > External**, and copy the
   **External Database URL**.
2. Save the age identity from Psono to a file outside the repository, readable only by you
   (`chmod 600`).
3. Make a file outside the repository, say `~/standby.env`, also `chmod 600`:

   ```bash
   RESTORE_DATABASE_URL=<External Database URL>
   BACKUP_AGE_IDENTITY_FILE=/path/to/the/identity/file
   BACKUP_B2_READ_KEY_ID=<keyID from "actionhub-backup-read">
   BACKUP_B2_READ_SECRET=<applicationKey from "actionhub-backup-read">
   ```

4. Check the host in `RESTORE_DATABASE_URL` (after the `@`, up to the `/`) is the one on
   `actionhub-db`'s **Info** page in the dashboard. Then, in the checkout of `main`:

   ```bash
   npm run restore-standby -- --env ~/standby.env
   ```

   It prints the backup it chose, such as `backups/actionhub-2026-11-24_030012.dump.age`: the
   standby holds everything up to that time (the nightly backup runs at 03:00 UTC). Anything
   written on Railway after it is lost unless Railway's database can be recovered later; note the
   time for the announcement.

   It warns if the backup is more than two days old (the nightly backup has been failing). It
   refuses any database but a new standby's: one holding volunteers, or one that isn't Action
   Hub's, so a wrong URL can't wipe anything. If it fails partway, it empties the standby again
   and can simply be run again. At the end it prints how many volunteers it restored. None counts
   as a failure, since `/api/health` would answer for an empty database too.

   If it refuses the standby itself because it holds volunteers (someone signed up before step
   2), or says it could not empty it, empty it by hand and run it again:
   `psql "<External Database URL>" -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public'`. This
   erases the standby's database: run it only before step 5, and only after checking the URL's
   host against `actionhub-db`'s **Info** page, as above.

5. On `actionhub-db`, **Access Control**, remove your IP address again. Nothing else does it for
   you in a rehearsal, where Auto Sync is off.
6. Delete `~/standby.env` and the identity file.

### 5. Resume the web service and check it

1. On `actionhub-web`, **Resume**. It may run a full build first, about ten minutes as in step 1.
   Start-up applies any migration newer than the backup. In **Logs**, look for
   `prisma migrate deploy` finishing and Next starting.
2. Open `<onrender.com URL>/api/health`: it answers `{"ok":true}`.
3. Open the `onrender.com` URL in a browser; the home page loads. (Google sign-in only works on
   `action.pauseai.info`, so sign-in is checked in step 6.)

### 6. Move `action.pauseai.info` to Render

1. On `actionhub-web`, **Settings > Custom Domains > Add**: `action.pauseai.info`. Render shows
   the `onrender.com` hostname to point it at.
2. In Cloudflare, `pauseai.info` > **DNS > Records**, find the `action` record. **Write down its
   current target and proxy status**: the failback puts them back.
3. Edit it: type `CNAME`, target the `onrender.com` hostname, proxy status **DNS only** (grey
   cloud), so Render can issue a certificate. Delete any `AAAA` record for `action`.
4. Back on Render, **Verify**. Once the certificate shows as issued (usually a few minutes), you
   may set the Cloudflare record back to the proxy status you wrote down.
5. Check `https://action.pauseai.info/api/health` answers `{"ok":true}`, sign in with Google,
   and open a page with data on it.

### 7. Resume the cron job

Only now, so the emails it sends link to a domain that works. On `actionhub-cron`, **Resume**,
then **Trigger Run**. Its log must show
`[cron-trigger] POST https://<web>.onrender.com/api/cron/daily`, with the web service's own URL.
If it shows `action.pauseai.info` or `CRON_URL is not set`, stop: suspend the cron job, fix
`CRON_URL` (step 3) and run it again. The log then shows `HTTP 200` and the jobs' results, and
healthchecks.io shows the run.

Tell Harry and the team that Action Hub is on the standby, and from what time data was lost.

### 8. Hold Railway's cron when Railway answers

As soon as Railway's dashboard works again (at once, if only the app is down), clear the
**Cron Schedule** of Railway's `Cron for digest` (Settings), noting it is `0 * * * *`. Otherwise
it runs every hour, Render refuses it, and it reports a failure to the same healthchecks.io
check the standby reports to. The failback puts the schedule back.

## Failback

Do this with Harry, once Railway is healthy again: `https://catalyse.up.railway.app/api/health`
answers. It replaces Railway's database, which is still as it was when Railway went down, with
everything written on Render since the failover. Pick a quiet time; Action Hub is offline for a
few minutes.

You need `pg_dump` and `pg_restore` 18 (see [Before you start](#before-you-start)), the Render
database's External Database URL, with your own IP added to its **Access Control**, and Railway's
public database URL (Railway > `Postgres` > **Variables** > `DATABASE_PUBLIC_URL`).

1. **Stop writes on Render.** Suspend `actionhub-cron`. On `actionhub-web`, **Settings >
   Maintenance Mode** on.
2. **Copy the data across.** Keep a copy of Railway's database as it is first, then restore
   Render's over it. `--single-transaction` means a failed restore changes nothing. `read -rs`
   asks for each URL without echoing it or keeping it in the shell's history.

   ```bash
   read -rs RAILWAY_URL; export RAILWAY_URL
   read -rs RENDER_URL; export RENDER_URL
   pg_dump --format=custom --file railway-before-failback.dump "$RAILWAY_URL"
   pg_dump --format=custom --no-owner --no-privileges --file render-final.dump "$RENDER_URL"
   pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction --exit-on-error \
     --dbname "$RAILWAY_URL" render-final.dump
   ```

   Then, on `actionhub-db`, **Access Control**, remove your IP address again.

3. **Restart Railway's web service** (it applies any migration that ran on Render only), and
   check `https://catalyse.up.railway.app/api/health`.
4. **Move the domain back.** In Cloudflare, set the `action` record back to the target and proxy
   status written down in failover step 6. Remove `action.pauseai.info` from `actionhub-web`'s
   Custom Domains. Check `https://action.pauseai.info/api/health`, and sign in.
5. **Put Railway's cron back.** Set `Cron for digest`'s **Cron Schedule** back to `0 * * * *`,
   and check the next hourly run on healthchecks.io.
6. **Delete the standby** once Railway has run for a day. On Render, first delete the Blueprint
   (its **Settings**; Render may call it **Disconnect**), which leaves its resources in place but
   stops a sync from recreating them. Then delete exactly `actionhub-web`, `actionhub-cron` and
   `actionhub-db`, and check all three are gone. The workspace holds other live services,
   another app's production among them: delete nothing else. Delete both dump files: they hold
   every member's personal data in plain text.

## Rehearsal

A rehearsal runs the failover up to the DNS switch, against a real backup, then deletes
everything. Run one after any change to `render.yaml`, the Dockerfiles or the backup format,
and at least twice a year. **Read the warning at the top of this page first.**

- **R1.** Failover steps 1 to 3 with the **Rehearsal** column of the table: `RESEND_API_KEY`,
  `NEXT_PUBLIC_GA_MEASUREMENT_ID`, `SENTRY_DSN`, `SENTRY_AUTH_TOKEN` and `CRON_HEALTHCHECK_URL`
  empty, `RAILWAY_ENVIRONMENT_NAME` `rehearsal`, and Auto Sync off (step 1.5). Enter `APP_URL`
  in step 3, while `actionhub-web` is suspended, on its **Environment** page, as its
  `onrender.com` URL, with **Save and deploy**, so links point at the rehearsal; step 5's
  **Resume** deploys with it.
- **R2.** Failover steps 4 and 5. Then, instead of step 7: on `actionhub-cron`, **Resume** and
  **Trigger Run**. Nobody is told the app has moved. The run's log shows, in order:
  - `[cron-trigger] no healthcheck configured (CRON_HEALTHCHECK_URL)`, then
    `[cron-trigger] POST https://<web>.onrender.com/api/cron/daily` with the web service's own
    URL. If it shows `action.pauseai.info` or `CRON_URL is not set`, suspend `actionhub-cron`
    straight away, fix `CRON_URL` (step 3), then resume it and trigger a run again.
  - `HTTP 200` and a result for each job. With no key, the jobs that email send nothing. When
    they run, `digest`, `nudges` and `notification-digest` report
    `{"skipped":true,"reason":"email not configured"}` and `deadline-reminders` reports
    `"emails":0`. A daily job reports `{"skipped":"not due"}` instead before 08:00 UTC, or after
    it if the restored backup already holds that day's run. `applications-summary` may report
    `"sent":N`: that counts email attempts, each a `[EMAIL NOT CONFIGURED] Would send to ...`
    line in the web service's logs. `csp-summary` may report `"sent":N` too: that counts the
    technical admins it tried to notify, with at most one such line each, for those who get
    notifications by email. No email leaves either way. No job should report `error`.

  Render must show the run as succeeded: a job's error inside the `HTTP 200` makes the trigger
  exit 1. Sign-in is not checked, since Google refuses the `onrender.com` origin.

  Then **Suspend** `actionhub-cron` and `actionhub-web` until R4: a cron job left running fails
  every hour against the suspended web service, and Render sends a failure notice each time.
  While the web service runs, the restored copy is reachable by anyone with its `onrender.com`
  URL, and password sign-in works for restored accounts, so keep that window short.

- **R3.** Skip steps 6 and 8: don't touch Cloudflare or Railway.
- **R4.** The same day, delete the Blueprint first, then exactly `actionhub-web`,
  `actionhub-cron` and `actionhub-db`, as in failback step 6, and check all three are gone;
  delete nothing else in the workspace. Then delete `~/standby.env` and the identity file. Write
  down how long each step took and anything in this page that was wrong or unclear, and send it
  to Harry.
