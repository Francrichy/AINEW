# AINEW PostgreSQL runtime refactor — dependency audit

Date: 2026-11-30  
Branch: `ainew-postgres-migration`  
Status: audit only; runtime still uses synchronous SQLite and must not be deployed as PostgreSQL yet.

## Verified current state

The PostgreSQL 18 disposable CI database successfully applies `migrations/0001_ainew_baseline.sql`. The migration integration test verifies the recorded migration, all 20 application tables, and that the Fleet-only legacy `app_kv` table is absent. Both GitHub Actions workflows passed for commit `4c9bd08dd82452b31bd853c8093e58825abc7dea`.

This proves the schema bootstrap, not that AINEW's live request handlers use PostgreSQL.

## Runtime dependency inventory

A source audit of the migration branch found synchronous SQLite access in these runtime modules:

| Module | Synchronous DB call sites | Main responsibilities |
|---|---:|---|
| `server.js` | 94 | Startup schema, authentication middleware, registration/login, account lookup, admin, AI requests, wallet call sites, Studio/live-talk |
| `billing.js` | 37 | Billing schema, plans, pricing, wallet ledger/balances, credit consumption and provider billing routes |
| `film-jobs.js` | 18 | Film job persistence, job status, charging/refunds |
| `studio-async-provider-adapters.js` | 21 | Asynchronous Studio provider jobs and charging |
| `studio-fal-adapter.js` | 16 | fal.ai Studio jobs, provider pricing and billing |
| `pawapay.js` | 6 | Pending payment lookup, verified callback, idempotent wallet/subscription credit |
| `studio-provider-adapters.js` | 2 | Synchronous Studio provider billing |
| **Total** | **194** | |

The count is a source-level call-site inventory, not a count of SQL statements or an estimate of completed migration work.

## Critical dependency findings

1. Authentication middleware runs for essentially every request and synchronously loads the user from `users`. Converting only `/api/register` and `/api/login` would leave authenticated requests tied to SQLite.
2. Registration relies on SQLite's `lastInsertRowid`; PostgreSQL must use `INSERT ... RETURNING id`.
3. The billing and wallet modules use synchronous transaction callbacks. These must become awaited PostgreSQL transactions with explicit rollback and connection release; replacing `better-sqlite3` with `pg` without rewriting callers is unsafe.
4. PawaPay callback processing must atomically lock/claim the pending payment and credit the wallet exactly once after authenticated provider verification. A normal read followed by independent writes is not sufficient under concurrent callbacks. The baseline now also enforces a unique, non-null `payments.ref` so one provider deposit ID cannot be linked to multiple application payments; the integration test verifies this index.
5. Live PawaPay must remain disabled until the PostgreSQL payment flow, callback concurrency/idempotency tests, merchant correspondent allowlist, and Render secret configuration have all been verified. A Live token being issued does not itself make checkout safe to enable. Never put the token in source code, GitHub, logs, or chat.
6. Studio/film job creation, provider callbacks, charging, and refunds must be tenant/user-owned and transaction-safe.
6. The current SQLite initialization executes DDL and data cleanup during server startup. PostgreSQL schema changes must instead be owned by versioned migrations; production startup must not silently create a local SQLite fallback.
7. The root `server.js` also contains many synchronous reads/writes outside auth and billing. A partial adapter would create split-brain data and is not an acceptable intermediate production state.

## Required implementation sequence

1. Introduce a PostgreSQL pool, connection lifecycle, parameterized query helpers, and transaction helper. Add an explicit test-only SQLite adapter only while legacy tests are being retired.
2. Refactor startup/schema initialization and authentication middleware to async PostgreSQL; then migrate register/login/`/api/me` with duplicate email/phone and password tests.
3. Move account, subscription, plan and pricing reads/writes to PostgreSQL. Preserve API response shapes.
4. Convert wallet balance, ledger, debit/credit, refunds and billing to atomic transactions; add concurrency and idempotency tests.
5. Convert PawaPay initiation/callback persistence and prove duplicate/concurrent callbacks cannot double-credit. Keep the environment disabled until separately configured and tested; never make a real charge during CI.
6. Convert Studio provider adapters, Live Talk, film jobs and async job persistence; test ownership, failure/refund paths and retry behavior.
8. Remove the production SQLite dependency and fallback only after all runtime call sites have migrated. Keep MlimaniFleet on a separate database.
9. Run full PostgreSQL integration, security/tenant-isolation, billing, wallet, payment callback and Studio suites before making the PR ready or merging.

## Non-negotiable boundaries

- This database and migration are AINEW-only.
- Do not create, import, or query Fleet tables or Fleet credentials in AINEW PostgreSQL.
- Do not run destructive SQL against the Render database as part of this migration.
- Do not switch PawaPay from Sandbox to Live or create a real payment.
- Do not merge or deploy while any runtime module still relies on the SQLite database.


## Automated migration readiness audit (2026-11-30)

Added `scripts/audit-sqlite-runtime.js` and the `npm run db:audit` command. CI now prints a per-module count of remaining synchronous SQLite `db.prepare`, `db.exec`, and `db.transaction` call sites. The audit intentionally excludes tests and migration SQL. It also fails closed if `AINEW_POSTGRES_RUNTIME_READY=true` is supplied while any audited SQLite call sites remain, and supports `--strict` for a zero-call-site release check. This is a guardrail, not a migration: the current application is still SQLite-backed until the counts reach zero and PostgreSQL integration tests pass.

A test suite verifies both that remaining legacy calls are reported and that the runtime-ready flag is rejected while they remain. The audit is now part of the PostgreSQL CI workflow.
