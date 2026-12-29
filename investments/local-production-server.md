# No script serves a production build locally

Size: S. Kind: tools.

## Problem

`next start` on a fresh build refuses to boot without `APP_URL`, `CRON_SECRET` and the SES settings, and the stubs it needs (`STUB_EMAIL`, `E2E=1` and the rest) live only inside `e2e/global-setup.ts`. In an agent pod `dev` (turbopack) can fail with too many open files, so a production build is the way to look at a page, and each session rebuilds that environment by hand.

## Fix

An npm script that starts the built app on `$PORT` with the same stubbed environment the e2e servers get, sharing the variable list with `e2e/global-setup.ts`.

## Hits

- 2026-12-10: nav-sidebar copied the e2e server's environment by hand to serve a build for screenshots
