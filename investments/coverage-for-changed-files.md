# No quick way to see coverage for only the files a change touched

Size: S. Kind: tools.

## Problem

Each uncovered line is found by a full `check-all` (about 7 minutes), so a change with four stray lines costs four extra runs.

## Fix

An npm script that runs the unit tests with coverage limited to files changed since `main` and prints their uncovered lines.

## Hits

- 2026-10-15 (x2): Phase 3 needed four extra runs for single lines (a cron registry wrapper, a dialog's error toast, an import path no test fed a new field, a chip's null guard), and its UX-review follow-up a fifth (a hint's click handler)
- 2026-11-25 (x5): each PR in the member-actions series needed an ad-hoc node script over coverage-final.json to see the touched files' uncovered lines
- 2026-12-10: nav-sidebar needed an ad-hoc script over coverage-final.json to list the new nav files' uncovered lines
- 2026-12-14: starter-tasks (#474) needed an ad-hoc script over coverage-final.json to find its one uncovered line
