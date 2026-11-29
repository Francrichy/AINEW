# AINEW PostgreSQL Migration Plan

## Status
Work branch: `ainew-postgres-migration`
Target branch: `main`
Status: assessment complete; implementation not yet complete.

## Why a connection-string change is insufficient
The runtime currently opens a local SQLite database with `better-sqlite3` in `server.js`. The database interface is synchronous (`db.prepare(...).get/all/run`, `db.exec`, and `db.transaction`). PostgreSQL clients for Node.js are asynchronous and use different placeholders, result shapes, transaction handling, and conflict/returning semantics. Replacing the package or adding `DATABASE_URL` alone would break authentication, billing, wallet, Studio jobs, and payment callbacks.

## Assessed runtime surface
The current runtime files contain approximately 194 database access points:
- `server.js`
- `billing.js`
- `film-jobs.js`
- `studio-provider-adapters.js`
- `studio-async-provider-adapters.js`
- `studio-fal-adapter.js`
- `pawapay.js`

The current schema includes account/authentication, usage limits, bots, API keys, plugin connections, payments, partner applications, billing plans, subscriptions, wallet balances and ledger, Live Talk sessions, and Studio job/configuration tables.

## Required implementation sequence
1. Introduce a PostgreSQL pool using `DATABASE_URL`, TLS settings appropriate for Render, bounded pool size, connection timeouts, and safe shutdown.
2. Add versioned, repeatable-safe SQL migrations for every table and index used by the runtime. Use PostgreSQL-native identity columns, constraints, timestamps, and indexes.
3. Replace the synchronous SQLite calls throughout every runtime module with awaited PostgreSQL queries. Use parameterized PostgreSQL placeholders, explicit transactions for wallet/payment/job state changes, and `RETURNING` for generated IDs.
4. Make route handlers and helpers async where required; handle transaction rollback and errors consistently.
5. Add a bootstrap Platform Admin process that hashes the initial password and refuses to overwrite an existing admin. Never ship a default password or expose secrets in the repository.
6. Keep PawaPay deposits disabled unless the production token, approved Tanzania correspondents, callback URL, and merchant configuration are present. Do not initiate live charges during automated tests.
7. Add integration tests against a disposable PostgreSQL database for registration/login, tenant/user isolation, wallet ledger idempotency, subscription activation, Studio job ownership, and PawaPay callback verification.
8. Configure Render with the PostgreSQL internal connection string as a secret environment variable. Do not commit credentials.
9. Only after all checks pass, merge the migration branch into `main` and allow Render to deploy.

## Data safety
The owner authorized removing the existing Fleet test records from the shared Render database. That destructive database operation has not been executed by this code change. It must be performed only by a verified migration/maintenance operation against the confirmed database, with a preflight check that targets only the approved Fleet data. Do not drop the database or unrelated objects.

## Release gate
Do not merge this branch into `main` while the runtime still depends on `better-sqlite3`, while any runtime module still performs synchronous SQLite queries, or while PostgreSQL integration tests are failing.
