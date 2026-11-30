# AINEW PostgreSQL Migration Plan

## Status
Work branch: `ainew-postgres-migration`
Target branch: `main`
Status: PostgreSQL baseline and disposable-database CI validation complete; runtime conversion not yet complete.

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

## Verified progress
- The baseline migration was applied successfully in GitHub Actions to a disposable PostgreSQL 18 database.
- The CI integration test verified that the migration version is recorded, all 20 expected AINEW tables exist, and `public.app_kv` is not created in the AINEW database.
- Static schema checks compare runtime-created tables and columns against the PostgreSQL baseline.
- The latest CI run recorded 117 tests: 115 passed, 2 failed. The failures were traced to test doubles that did not correctly model the bot-count query and LiveAvatar owner-scoped lookup. Those two test fixtures have since been corrected in commits `eee8dd4b902c7f2f298c33a38677c4992543a16c` and `dd2b97baf5d88d3c33413531548fdc75d85cf46a`; a new Actions run for the corrected head is still required.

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

## Agreed database ownership and continuity plan
- The currently provisioned Render PostgreSQL instance is reserved for AINEW only.
- The current free database plan is scheduled to expire on 2026-12-19. The owner intends to pay to continue the same database/service before expiry so AINEW can retain its database and continue operating. Confirm the paid plan and renewal in Render before the expiry date; do not assume the free instance automatically becomes permanent.
- MlimaniFleet will receive a separate PostgreSQL instance later. Do not put Fleet application tables or customer data into the AINEW database, and do not connect the Fleet service to AINEW's `DATABASE_URL`.
- Keep AINEW's database credentials and Render environment configuration separate from the future Fleet database credentials.

## Data safety
The owner authorized removing the existing Fleet test records from `public.app_kv` before the current database is used exclusively for AINEW. That destructive database operation has not been executed. It must be performed only by a verified maintenance operation against the confirmed Render database, with a preflight check that targets only rows in `public.app_kv`. Keep the table and database; do not drop them or touch unrelated objects.

## Release gate
Do not merge this branch into `main` while the runtime still depends on `better-sqlite3`, while any runtime module still performs synchronous SQLite queries, or while PostgreSQL integration tests are failing.


## PawaPay Live safety gate (added 2026-11-30)
- Live deposit initiation now requires all of: `PAWAPAY_ENV=live`, `PAWAPAY_LIVE_ENABLED=true`, `AINEW_POSTGRES_RUNTIME_READY=true`, a non-empty `PAWAPAY_API_TOKEN`, and an approved Tanzania correspondent list in `PAWAPAY_TZA_CORRESPONDENTS`.
- The runtime-ready flag must not be set until every AINEW runtime database call site has moved to PostgreSQL and payment callback concurrency/idempotency integration tests pass.
- Missing any one requirement blocks Live initiation. Automated tests use a fake token and never contact PawaPay or initiate a real deposit.
- This is an additional safety gate, not evidence that the PostgreSQL runtime conversion is complete. The application still uses SQLite until the full refactor is finished.

## Additional PostgreSQL modules prepared (2026-11-30)
The following standalone modules have since been added on the migration branch. They are still **not mounted into the production server**:
- `api-keys-postgres.js` and `api-chat-postgres.js`: API key lifecycle and `/v1/chat` wallet billing.
- `connections-postgres.js`: owner-scoped GitHub/Render connection management with encrypted secret storage.
- `plugin-preferences-postgres.js`: owner-scoped built-in plugin preference upserts.
- `liveavatar-postgres.js`: LiveAvatar catalog, token creation, connected/end callbacks and PostgreSQL-backed session billing.
- `db/daily-usage-postgres.js`: East Africa date-aware atomic daily counters.
- `bots-partners-postgres.js`: owner-scoped bot CRUD and partner application submission.

Tests and static module-audit entries were added for these modules. The latest commit containing these changes is `28ed33eb8d3e1e828e022ab9990824fa4fab94a8`. CI status for this exact head has not yet been returned by the GitHub Actions lookup, so these latest additions must not be described as CI-verified. Runtime wiring and end-to-end tests remain outstanding.

- `fleet-connector-postgres.js`: PostgreSQL-backed Mlimani Fleet MCP token verification, encrypted connection storage, owner-scoped disconnect and tenant-scoped tool metadata.
- Corresponding tests were added in `tests/postgres-fleet-connector.test.js`.
- Latest branch head before the two test-fixture corrections was `d8646ca1215c5753e8d1617ed7c6917603276e18`; CI failed on that head. The corrected branch head is now `dd2b97baf5d88d3c33413531548fdc75d85cf46a`. GitHub Actions has not yet returned a run for this corrected head, so no green CI claim is made. The earlier 104/104 green result applies only to its earlier verified commit.


## Current continuation checkpoint (2026-11-30)
- Fixed the bot plan-limit test fixture so it matches PostgreSQL `COUNT(*)` query text.
- Fixed the LiveAvatar ownership test fixture so it returns a session only when both session ID and user ID match.
- These are test-fixture corrections, not a claim that the production route logic has passed a fresh CI run.
- Added `composio-postgres.js` for Composio connected-account linking/verification, provider tool schema loading, tenant-scoped execution, and concurrency-safe monthly free usage reservations. Added focused tests and included the module in the static PostgreSQL audit. This module is still standalone and is not mounted in the active server runtime.
- Remaining plugin work includes integrating this module with the existing catalog/tool-call planner, verifying write-action consent in the shared tool loop, and end-to-end testing free-tier caps and provider failures.
- The strict SQLite audit remains a release blocker. No runtime cutover, Render deployment, or PawaPay Live activation has occurred.


### Composio shared-agent contract update (2026-11-30)
- PostgreSQL Composio tool descriptors now match the existing agent executor contract (`cx`, `name`, `plugin`, `slug`, `w`, `d`, `schema`).
- The adapter returns OpenAI-compatible function specifications alongside raw descriptors, preserving the write-action consent flag for the shared approval flow.
- Added tests for active-connection schema loading, pending-connection exclusion, free-plan plugin filtering, and write-consent metadata.
- Still not mounted into the production runtime: the active runtime uses synchronous SQLite across authentication, chat, connections, tool execution, and approval state. Do not register only the Composio routes while these dependencies remain on SQLite.


### Studio Async PostgreSQL hardening (2026-11-30)
- Reviewed the existing PostgreSQL Studio Async adapter for Motion (Runway/Luma), Animation (Replicate), and Avatar Video (HeyGen).
- Corrected HeyGen script duration estimation to count whitespace-separated words, and added tests for duration bounds and provider status normalization.
- Successful completed jobs now mark the reserved charge as captured.
- If a provider has accepted a generation request but the subsequent PostgreSQL job update fails, the adapter no longer automatically refunds the customer while the remote generation may still be running; it records a capture-review state when the database is available.
- The adapter remains standalone and is not yet mounted into the live runtime. Production integration requires the full PostgreSQL runtime cutover and worker/recovery validation.

- Additional Studio Async tests exercise an atomic Wallet debit + job insert, provider job ID persistence, tenant-scoped polling, and transition from `reserved` to `captured` when generation completes.


### PawaPay PostgreSQL payment verification hardening (2026-11-30)
- Deposit callback verification now requires the provider-reported TZA/TZS amount to exactly match the amount stored for the pending payment before any Wallet/subscription credit is applied.
- Provider fetch, clock and deposit ID generation are injectable for deterministic tests.
- Added tests proving amount mismatches do not enter the credit transaction and PawaPay Live initiation remains blocked unless every explicit readiness gate is enabled.
- PawaPay Live remains disabled in the active runtime; this is test coverage only, not a live payment activation.


### Remaining legacy runtime audit breakdown (2026-11-30)
The strict audit currently reports 194 synchronous SQLite call sites in the active legacy runtime files:

| File | prepare | exec | transaction | Total |
|---|---:|---:|---:|---:|
| server.js | 83 | 9 | 2 | 94 |
| billing.js | 33 | 1 | 3 | 37 |
| film-jobs.js | 17 | 1 | 0 | 18 |
| studio-async-provider-adapters.js | 20 | 1 | 0 | 21 |
| studio-fal-adapter.js | 14 | 2 | 0 | 16 |
| pawapay.js | 5 | 0 | 1 | 6 |
| studio-provider-adapters.js | 2 | 0 | 0 | 2 |
| **Total** | **174** | **14** | **6** | **194** |

The corresponding PostgreSQL modules are standalone ports and are not yet mounted in the production Express runtime. The next critical milestone is a complete runtime composition/cutover (including the primary chat/tool loop, login middleware, subscription and Wallet flows, all Studio routes, and payment callbacks), followed by a strict audit of zero legacy call sites and end-to-end tests. No SQLite trial rows or Fleet data have been deleted.


### PostgreSQL chat/agent route port (2026-11-30)
- Added `chat-postgres.js` with PostgreSQL-backed `/api/chat` and `/api/approve` routes, EAT daily usage counters, owner-scoped Studio chat sessions, Ethan/Ngina session prompts, bot instructions, model fallback, Wallet charging, tool execution, and explicit approval before write-capable plugin tools.
- The module accepts the Composio/plugin catalog and execution adapters as dependencies so it can share the existing tool descriptors without reaching into SQLite.
- Added tests for normal free-model chat usage and the user approval gate for plugin write operations; included the module in the static PostgreSQL audit.
- The chat module is still standalone and not mounted in the active server. Runtime composition must supply verified user info, tool metadata, and tenant-scoped execution functions before cutover.

- Added `createPostgresComposioAgentAdapter` to bridge active Composio descriptors into the PostgreSQL chat agent, retaining tenant-scoped descriptors and requiring an explicit `approved: true` signal before executing write-capable Composio tools. The chat route now passes that approval context only after the user approves the pending action.

- Studio Async submission now treats ambiguous network timeouts/resets as a manual capture-review case instead of issuing an automatic Wallet refund, because the provider may have accepted the generation request before the connection failed. A focused regression test protects this behavior.

- For ambiguous Studio provider submission outcomes, the route returns HTTP 202 with a `submission_review` job state and an explicit instruction not to submit the same generation again, reducing the risk of duplicate provider jobs and duplicate charges.


### Mlimani Fleet chat adapter (2026-11-30)
- Added `createPostgresFleetAgentAdapter` to load only the authenticated tenant's active, unexpired Fleet MCP tools, expose function schemas to the chat agent, and call the stored tenant-specific endpoint/token.
- The adapter re-reads the owner-scoped connection before every tool execution, checks expiry, and enforces explicit approval for the Fleet write-approval tool.
- Added tests for tenant scoping, expiry, token use, MCP execution and write-action approval. This is still not mounted in the production runtime.


### Shared plugin-agent composition (2026-11-30)
- Added `plugin-agent-postgres.js` to combine multiple PostgreSQL plugin adapters behind the chat agent's `activeTools`, `getTool`, and `executeTool` contract.
- It merges function schemas/notes, tracks the owning provider per user and tool name, prevents cross-tenant descriptor lookup, and forwards explicit approval context to the provider adapter.
- Composio and Mlimani Fleet adapters can now be composed into one PostgreSQL chat tool layer. Built-in tools and GitHub/Render connectors still need their own PostgreSQL adapters before the full catalog can be mounted.

- Fleet chat execution rechecks the active connection, expiry, and current tool membership in the owner's stored MCP tool list on every call, preventing stale cached descriptors from invoking removed tools.


### Platform Admin middleware (2026-11-30)
- Added a PostgreSQL-runtime-compatible admin middleware preserving the existing `x-admin-key` contract, using constant-time comparison and failing closed when `ADMIN_KEY` is absent.
- Added tests for valid, invalid, and unconfigured admin-key behavior. The runtime bootstrap must supply this middleware to admin/billing routes.


### PostgreSQL image route (2026-11-30)
- Added `image-postgres.js` for the `/api/image` route using PostgreSQL EAT daily usage counters, the existing prompt safety filter, optional OpenRouter prompt translation, Pollinations image generation, and quota rollback on provider failure.
- Added tests for image response encoding, unsafe prompt rejection before quota use, and daily usage rollback. The route is standalone and not mounted in production.


### Account `/api/me` parity correction (2026-11-30)
- Corrected PostgreSQL account summary to preserve the existing daily message policy: anonymous users receive `ANON_DAILY`, free users without Cash Wallet funds receive `FREE_DAILY`, and users with Cash Wallet funds or paid plans have no daily message cap.
- The summary now reads anonymous daily/image usage as well as signed-in usage, applies the anonymous/free/paid image limits, and preserves legacy video credits until that account enters the new Wallet-credit mode.
- Added tests for anonymous limits, free-user limits, Cash Wallet unlimited usage, and legacy video credit display.


### Built-in plugin PostgreSQL adapter (2026-11-30)
- Added `builtin-plugins-postgres.js` to expose the existing built-in catalog tools through the PostgreSQL plugin-agent contract: weather, currency rates, Swahili headlines, Wikipedia, calculator, Tanzania time, VAT, and loan calculations.
- Built-in tools are exposed only when the authenticated user's `plugin_prefs` row is enabled and their current plan is eligible. Execution rechecks both the user's current plan and the enabled preference on every call, so a stale chat tool descriptor cannot continue after a plugin is switched off.
- Replaced the legacy calculator's dynamic `Function` evaluation with a bounded arithmetic parser for numbers, parentheses, +, -, *, / and exponentiation. Invalid expressions and non-finite results are rejected.
- Added focused tests for tenant-scoped tool visibility, preference rechecks, calculator safety, VAT, and loan calculations.
- On commit `da10e54a20a72562bd0d9cd0ce4466239be98a56`, GitHub Actions Node checks passed **151/151 tests (0 failures)**, PostgreSQL baseline migration succeeded against the disposable CI database, and Studio validation passed.
- The active server still uses the synchronous SQLite runtime. The reporting audit still counts 194 legacy call sites; the strict zero-call-site release gate has not passed. These standalone modules are not a production cutover.

- The existing `builtin-plugins-postgres.js` adapter also implements the shared chat contract and rechecks plugin preference/plan permission before every execution. It can be composed with Composio and Mlimani Fleet through `plugin-agent-postgres.js`; GitHub and Render connector execution still need PostgreSQL adapters.


### Route ownership and concurrency cleanup (2026-11-30)
- Separated account summary routes (`/api/me`, `/api/plans`, `/api/usage`) from `/api/developer`, `/api/keys`, `/api/bots`, and `/api/partners/apply` so the eventual runtime composition does not register duplicate Express routes.
- API key creation now checks the five-key cap and inserts under a per-user PostgreSQL advisory transaction lock. Bot creation similarly checks plan limits and inserts under a per-user advisory lock, preventing concurrent requests from exceeding plan limits.
- Added a dedicated developer info route and updated module tests to reflect the non-overlapping route boundaries.


### Core PostgreSQL route composition (2026-11-30)
- Added `runtime-postgres-core.js` to mount PostgreSQL auth, optional user authentication middleware, account summary, billing/Wallet, developer information, API keys, bots, partner applications, and Platform Admin routes in a deliberate order.
- The composition installs the auth middleware after public registration/login routes and supplies separate authenticated-user and constant-time Platform Admin middleware to protected modules.
- Route ownership was made non-overlapping: account summary, developer info, API keys, bots and partner applications each have a single module owner. This is a core-route composition helper, not a complete production server entrypoint; Studio, chat, plugins, video, background jobs and PawaPay still require full integration and endpoint parity tests.


### PostgreSQL AI/Studio route composition (2026-11-30)
- Added `runtime-postgres-ai.js` to compose the PostgreSQL plugin runtime (built-in, Composio, Fleet, GitHub/Render connection management), `/api/chat`, `/api/approve`, `/api/image`, `/v1/chat`, Studio provider adapters, Studio Async, fal.ai Studio, LiveAvatar, Film Jobs and PawaPay routes.
- The composition uses the actual configured plan keys for plugin entitlement checks and accepts explicit provider/model dependencies from the eventual server bootstrap.
- Added a composition test that checks key endpoint presence and duplicate method/path registrations. This remains a route-composition helper; it is not yet wired to `package.json` or Render, and background-worker/static asset/legacy video parity remains outstanding.


### Combined PostgreSQL application route entry (2026-11-30)
- Added `runtime-postgres-app.js`, which initializes and mounts the PostgreSQL core routes first, then composes the AI/Studio/plugin/Film Jobs/PawaPay routes using the same Wallet, user-auth middleware and Platform Admin middleware.
- Added an integration-style route registration test checking no duplicate method/path pairs, core authentication routes, chat/image/API endpoints, and the PawaPay webhook/router mounts.
- This is now the combined route composition entry point for a future `server-postgres.js`, but it still does not replace the current `server.js`: static asset serving, the legacy `/api/video` workflow, background worker lifecycle, complete endpoint parity and a full PostgreSQL runtime smoke test remain release blockers.


### Legacy `/api/video` PostgreSQL port (2026-11-30)
- Added ordered migration `0002_video_jobs.sql` for durable video jobs and short-lived reference images. The migration runner now applies all numbered SQL migrations once using the `schema_migrations` ledger.
- Added `video-postgres.js` with `/api/video/reference`, `/api/video/estimate`, `/api/video`, job status/file endpoints, atomic Wallet reservation + EAT daily quota enforcement, provider polling, output storage, refunds for explicit provider failures, and a manual-review/no-auto-refund path for ambiguous provider outcomes.
- Startup recovery resumes queued jobs and OpenRouter jobs with stored provider IDs; interrupted synchronous Pollinations jobs are marked for review rather than submitted twice. Reference images are retained while a job remains in review.
- The AI/Studio route composition mounts video routes and runs queued-job recovery. Tests cover Wallet reservation, successful capture, failure refunds, ambiguous timeouts, and reference image serving. Full UI/API parity and long-running worker behavior still need staging validation before cutover.
