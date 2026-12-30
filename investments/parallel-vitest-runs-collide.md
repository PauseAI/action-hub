# Two vitest runs at once wipe each other's databases and coverage

Size: S. Kind: tools.

## Problem

Every vitest run shares one test template database, one `vitest_` schema prefix and one `coverage/` directory. A second run in the same checkout, or in another worktree against the same Postgres, drops the first one's databases mid-run (`dropStale` in `test/pg.ts` drops every `vitest_` schema, not just its own run's) or refuses to start on the coverage lock. The failures read as "template database does not exist", "table … does not exist", `PrismaClientInitializationError` or "Server has closed the connection", with every file passing alone.

## Fix

A per-run database prefix and reports directory in `test/pg.ts` and `scripts/test-unit.ts`, from an env var or the pid, with `dropStale` dropping only stale runs' schemas.

## Hits

- 2026-10-15 (x6): P4-05, P4-14, P4-07, P4-20 and P4-19 runs beside other agents' runs in the same checkout failed 49 to 100 suites or refused to start on the coverage lock; in Phase 6 two agents' single-file runs of the project page test dropped each other's databases, so each waited for the other
- 2026-10-23: the dependency-lag rework, in its own worktree, lost 78 tests when another worktree's run started mid-run
- 2026-11-18: a background `pkill -f` matched its own shell, so an earlier `check-all` kept running beside the next; 19 tests timed out and coverage hit a PARSE_ERROR across eight unrelated files
- 2026-11-22: profile pictures ran one test file during `check-all` and lost the whole check-all run to missing tables
- 2026-12-10: the Luma cover ran single test files during `check-all`; the check-all run lost ~30 unrelated tests to missing tables and had to be rerun (6 min)
- 2026-12-10: onboarding-team-ux ran single test files beside its own `check-all` and lost the run to 40+ unrelated failures and a PARSE_ERROR; a `pkill -f vitest` also killed its own shell
- 2026-12-29: the sample data setup ran one test file beside its own full unit run, which lost 243 tests to missing tables and had to be rerun (7 min)
- 2026-12-30: a `/code-review` agent ran a probe test during the opportunities unit run, which lost the sample data test to a dropped database and had to be rerun (5 min)
