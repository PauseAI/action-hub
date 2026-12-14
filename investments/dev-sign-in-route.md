# A headless screenshot can't sign in as a dev account

Size: S. Kind: tools.

## Problem

Signing in as a seeded dev account means running `localStorage.setItem` in the page, which a screenshot tool that only clicks, fills and navigates (the pod's `shot`) can't do. A screenshot of a signed-in page meant dropping a throwaway HTML file into `public/` to set the token and redirect, then deleting it.

## Fix

A development-only route that takes a `dev-` token, stores it and redirects, refused outside `NODE_ENV=development`, so any signed-in page is one URL away.

## Hits

- 2026-11-11 (x2): screenshots for two features each needed the throwaway page
- 2026-11-22: profile pictures needed the throwaway page again to check the header avatar locally
- 2026-11-25: screenshots of a passwordless account's settings needed a `tmp/` script to give the seeded volunteer a known password, sign in through `/login` with `shot`, then clear the password again
- 2026-11-25: per-role screenshots for member-manage-panel (#435) fell back to `npm run snapshots`, as shot could not sign in as lead or deputy
- 2026-12-14: UK and non-UK Home screenshots for first-steps-home (#475) needed a throwaway e2e spec run through `npm run snapshots`, as shot could not sign in
