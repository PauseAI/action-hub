# Snapshot lanes collide generating the Prisma client

Size: S. Kind: small fix.

## Problem

After `schema.prisma` changes, or a rebase touches it, each lane of `npm run snapshots` runs `npm run generate` in its own global setup (`e2e/global-setup.ts`). They write to one folder at once, and all but one stop with "generated/prisma exists and is not empty but doesn't look like a generated Prisma Client".

## Fix

`scripts/snapshots.ts` generates the client once, before it starts the lanes.

## Hits

- 2027-01-02: three of four lanes captured nothing after a rebase, one extra run
