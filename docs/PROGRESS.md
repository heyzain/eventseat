# EventSeat V3 progress

As of 2026-11-20 in Asia/Karachi. Step 0 documentation drafted and pending owner approval. Steps 1–7 are pending. All acceptance tests are planned and have not been executed.

## Baseline and repository inspection

| Item | Observed result |
|---|---|
| Branch and baseline | main at e4727f2670464c91cdf3285bc9185cd6b8351811, matching local origin/main tracking ref. Commit message: chore: setup EventSeat spec, design tokens, agent contract, and anchor screens. No remote refresh performed. |
| Worktree at start | No tracked modifications or staged changes. docs/AI-EXECUTION-PLAYBOOK.md already existed untracked. |
| Product source | docs/SPEC.md header says EventSeat V3 and §6 lists exactly 17 ordinal criteria. |
| Agent contract | AGENTS.md has V2 heading and current engineering constraints. CLAUDE.md decodes to @AGENTS.md only, UTF-16LE with BOM. No independent instruction divergence. Claude CLI was detected, its import was not executed or validated. |
| Images inspected | 01 Discover: hero/search/filter/cards. 02 Seat selection: three columns and countdown. 03 Checkout: stepper/two columns and illustrative payment fields. 04 My Tickets: split wallet and paper QR. No organizer #5 or scanner #6 PNG among the tracked/on-disk references. |
| Dependency checks | Node and npm local version read succeeded. npm view returned ENOTCACHED. Official release sources and registry metadata used where accessible. Full dependency resolution is a Step 1 gate. |

## Tool and skill availability

| Capability | Verification |
|---|---|
| Superpowers brainstorming and writing-plans | Both instruction packages read successfully. Applied repository recon, architecture alternatives, proposed decisions, builder review and small implementation slices. This owner-requested planning draft precedes approval. |
| Vercel project skills | Readable local SKILL.md files confirmed for vercel-composition-patterns, vercel-react-best-practices and web-design-guidelines. skills-lock.json lists nine entries. The six additional entries were not found in the repository skill directory or verified as active. No Vercel action executed. |
| Trail of Bits | differential-review and sharp-edges read successfully. insecure-defaults absent from the available skill catalog and project skill directory, so not verified usable here. No code audit was run on this documentation-only task. |
| Design review | Independent builder check reviewed proposed architecture and raised late-payment timing, transfers/refunds, sale and price promises, mixed inventory, and realtime invalidation. Decisions and test plan capture those issues and the cross-boundary recovery cases. |

## Step 0 verification and status

- Ran git status --short --branch, git branch -vv, git log -1, git show -1 --stat and git ls-files design/screens for baseline. Read required inputs and the proposed execution playbook. Decoded CLAUDE.md and visually inspected all four PNGs.
- Step 0 produces ARCHITECTURE.md, DECISIONS.md, IMPLEMENTATION-PLAN.md, ACCEPTANCE-MATRIX.md and PROGRESS.md. PowerShell verification passed for the V3 title, exact ordered AC-01–AC-17 coverage, Steps 0–7, local document links, generated-document whitespace, worktree scope and baseline SHA. git diff --check passed. Only these five new docs and the pre-existing untracked playbook are listed by git status.
- Application tests, migrations, builds, deployment and release checks have no Step 0 result. No application code, packages or commits added.
- Owner selected Stripe-hosted Checkout and stable Next.js 16.x App Router. The observed stable patch is 16.4.6, to be rechecked at Step 1. Launch market, settlement, payment policy and other Step 0 decisions still await approval. Next action is owner review of Step 0. Step 1 starts only after approval and the approved docs checkpoint.

## Step 1 — Scaffold and database foundation

Status: Step 1 verified on step-1-foundation at 06e0d35. Step 2 starts from this verified foundation.

- 1A adds the Next.js 16 App Router, dedicated Node TypeScript API and worker, npm workspaces, a strict compiler configuration, lint and CI, and loopback PostgreSQL/Redis services. The worker exposes readiness and has no job handlers in this slice. [Local setup and verification](LOCAL-DEVELOPMENT.md).
- 1B adds the Drizzle identity, organization, venue/seat-map and event/staff tables and the first forward migration. The migration role owns DDL. The API role has table-specific read/write grants. The worker has schema usage until its first job. The integration test exercises a fresh schema, replay, tenant-scoped FK rejection, restrictive deletes and role boundaries. Feature schemas and state transitions remain in their planned slices.
- Official release metadata showed Next.js 16.4.6, Node 24.22.3 security release and PostgreSQL 18.7. The manifests use these Step 0 lines and stable dependency candidates, with TypeScript 6.0.3 pending toolchain confirmation. The local Windows runner reports Node 24.14.0 and npm 11.9.0. Exact peer resolution and advisory results are outstanding.

| Command or check | Actual result |
|---|---|
| `node --test --test-isolation=none tests/unit/readiness.test.mjs` | Red before implementation with missing readiness module, then two tests passed. Default subprocess test isolation hit EPERM in this session. |
| `npm run test:unit` | PASS, 2/2 after the independent review fixes. |
| `npm run test:e2e` | Expected exit 1 with an explicit missing-suite message after the runner fix. No browser tests exist at this milestone. |
| `node --check` on non-TSX authored JS/TS, JSON parsing, and `git diff --check` | PASS. These are syntax and diff checks. |
| `npm view next@16.4.6 version --offline=false` | Registry request failed with ECONNREFUSED in the restricted session. |
| `npm install --package-lock-only --ignore-scripts` | ENOTCACHED resolving npm metadata. No lockfile produced. |
| `npm ci` and `npm audit --audit-level=high` | EUSAGE and ENOLOCK respectively. Both require the lockfile. |
| `npm run lint`, `npm run typecheck`, `npm run build` | Blocked. ESLint and TypeScript binaries are unavailable without dependencies. |
| `npm run test:integration` and `npm run db:migrate` | Blocked at import of pg and drizzle-orm respectively. No migration applied and no real PostgreSQL assertions executed. |
| `docker compose config --quiet` | Docker command unavailable. Compose startup and built-service smoke are pending. |

Independent spec/code review checked schema and migration parity, role privileges and the tooling. Addressed unbounded migration lock acquisition, Next.js declaration generation, loopback web binding, test database identity validation, and misleading zero-test success. `git diff --cached --check` had an empty index to inspect. A staged review and both local checkpoint commits follow successful verification.

The December 3 results below supersede the earlier install and compiler blockers on the owner terminal.

### 2026-12-03 — Lockfile generated

- The owner generated the root package-lock.json from the EventSeat directory. Its root package name and engine requirements match package.json. npm ci --dry-run --ignore-scripts --no-audit --offline accepted the lockfile. This run did not install packages.
- The owner's online npm run reported four moderate findings. Advisory names and production exposure still require the online audit reports. The offline audit cannot replace that evidence.
- npm run test:unit passed 2/2. The current shell reports Node 24.14.0 and npm 11.9.0. The repository requires Node 24.22.3 or newer within 24.x.
- Next verification uses supported Node 24, a full npm ci, online audit, lint, typecheck and build. GitHub Actions remains the planned PostgreSQL and Redis check path.

### 2026-12-03 — Windows verification

- Owner CMD, Node 24.23.0: npm ci installed 404 packages. Lint initially passed with one PostCSS default-export warning. Typecheck and the Next.js 16.4.6 production build passed, including the health route. Retained the Next.js-generated TypeScript settings.
- Follow-up in the shared workspace: named the PostCSS config export and re-ran lint cleanly. Typecheck passed and unit tests passed 2/2. The restricted session recompiled the Next.js app but failed to spawn its build worker with EPERM. The successful full build evidence is from owner CMD before the equivalent config-export cleanup.
- Owner online npm audit --omit=dev found zero vulnerabilities. Full npm audit reported four moderate entries in the GHSA-67mh-4wv8-2f99 dependency chain. npm explain confirmed drizzle-kit 0.31.11 → @esbuild-kit/esm-loader → @esbuild-kit/core-utils → esbuild 0.18.20. The advisory concerns the esbuild development server. EventSeat uses this tooling for migration generation and does not start that server. The forced audit fix would downgrade drizzle-kit to 0.18.1. No forced dependency change was applied.
- PostgreSQL and Redis were unavailable at their local default ports. Migration replay, database role checks and three-service smoke remain pending on GitHub Actions Verify or a runner with disposable PostgreSQL and Redis. No push or deployment was performed.

### 2026-12-03 - Step 1 verified

- GitHub Actions Verify #2 passed in 1m 11s on step-1-foundation at commit 06e0d35, as shown in the owner's Actions screenshot. The workflow covers install, lint, typecheck, build, PostgreSQL migration and integration tests, and web/API/worker smoke against PostgreSQL and Redis. [GitHub Actions](https://github.com/heyzain/eventseat/actions)
- Verify #1 at 129ba82 reached the database integration assertions and failed on the expected delete error. PostgreSQL blocked the delete. Commit 06e0d35 corrected the assertion to check SQLSTATE 23001 and the seat-map foreign key on a venue referenced only by its seat map.
- Next checkpoint: Step 2A, sessions and accounts, followed by Step 2B, organization and role guards.

## Step 2 — Identity and scoped permissions

Status: Step 2 verified on step-2-identity at `b1d6973`. Baseline is Step 1 CI commit `06e0d35`.

- 2A adds email/password signup and sign-in, verification and resend, password reset, session rotation/revocation, logout, account profile, and a local verification/reset mail capture worker. PostgreSQL stores hashed token identifiers. Redis limits account requests and auth writes validate the configured browser origin.
- 2B adds server-side organization membership and event staff guards, invitations, serialized owner changes and an append-only audit log. Organization scope follows the session and database membership. Gate access follows an active assignment for the requested event. The actual admission/check-in route remains in Step 6.
- First `npm run test:unit` run failed loading the missing auth/access modules. The final unit run passed 9/9. `npm run lint`, `npm run typecheck` and `git diff --check` passed. `npm run build` compiled the web bundle and then hit the restricted Windows process runner's Next.js worker spawn EPERM.
- `npm run test:integration` stopped at missing TEST_DATABASE_URL. `node --env-file=.env.example scripts/run-tests.mjs integration` reached the disposable PostgreSQL connection attempt and received ECONNREFUSED at 127.0.0.1:5432. The migration replay, account lifecycle, access/audit and Redis integration assertions are authored and still require a live runner.
- Independent review assessed scope, transaction ordering and safe defaults. It found missing verification resend, stale invitation reactivation and shared proxy address throttling. Resend and invitation fixes have regression assertions. Production needs a trusted ingress per-client rate limit and a delivery provider. The current application limits use the socket peer and account key, and do not trust caller-supplied forwarding headers.
- The differential review and sharp-edges references were available and applied to the auth/authz change. Insecure-defaults was not available in the selected environment or repository skill inventory.
- No dependency or lockfile change. The owner reported that the full build passed in Windows CMD, then committed and pushed the combined Step 2 verification checkpoint.
- GitHub Actions Verify #3 passed in 1m 27s on step-2-identity at b1d6973, as shown in the owner screenshot. The workflow covers Windows build, PostgreSQL migration and replay, PostgreSQL/Redis account and RBAC integration, and service smoke. [GitHub Actions](https://github.com/heyzain/eventseat/actions)
- Step 2 AC-01 assertions passed in CI. Later event management and operations surfaces extend the criterion in Steps 3 and 6. The next planned milestone is Step 3, organizer publishing and discovery.

## Step 3 — Organizer publishing and discovery

Status: Verify passed on `step-3-publishing` at `d07471b`. The latest PR failure reported after `b157e32` reached the Organizer browser check. Merge awaits a passing PR run.

- Venue drafts support stands, reserved seat rows and coordinates, accessible seat labels and general admission. Published layouts are sealed snapshots. Event publication validates organization approval, layout ownership, pricing coverage, integer minor-unit prices and sale dates, then allocates event-specific reserved/GA inventory in one transaction. Expected-draft comparisons stop stale publishing.
- Organizer workspace supports venue and layout setup, event drafts, tier prices, publish and sale actions, and event staff assignment. Design follows the documented tokens and organizer layout. No approved organizer #5 image was available. The current editor assigns a single tier to each section. GA tables allow later expansion to multiple tier buckets. Promo quotas and post-sale cancellation recovery remain in their planned phases.
- Discovery follows reference #1 with original concert artwork, server-rendered filters and event details. Searches use URL navigations and pass through the same bounded, parameterized API filters. Public output excludes tenant data and unpublished drafts. The sale display follows the database clock. Booking begins in Step 4.
- The first publishing unit run failed on the missing publishing module. Final checks passed: npm run test:unit (15/15), npm run lint, npm run typecheck and git diff --check. The Next.js build compiled and then stopped at the runner's TypeScript-worker spawn EPERM. The database suite with example settings reached PostgreSQL and received ECONNREFUSED. The browser suite was attempted and could not start the built Next app. CI now invokes a Chrome smoke test for responsive width, keyboard/labels and delayed filter responses. It uses synthetic catalog and organizer responses. Live PostgreSQL tests separately cover snapshot sealing, concurrent publishing, inventory independence, discovery and tenant scope.
- Independent review found a stale-draft publish risk and a gap in snapshot child immutability. The expected-draft and seal changes address both. The owner committed and pushed the combined Step 3 verification checkpoint.
- Owner Windows CMD: npm run build passed. Retried npm run test:e2e against the built app. The app started, then the smoke test timed out waiting for Chromium debugging. No browser assertions ran in this session.
- GitHub Actions Verify #8 passed in 1m 30s at d07471b, as shown in the owner screenshot. CI covers PostgreSQL migration and publishing integration, Chrome discovery and organizer UI smoke, and the Windows build. Step 3 coverage contributes to AC-01 and AC-12. [GitHub Actions](https://github.com/heyzain/eventseat/actions)
- The PR Chrome run observed focus on the header link after Tab. The test now explicitly resets the focus start and checks that activating the skip link focuses the event results. Lint and 15 unit tests passed. The restricted Windows session could not start Chromium debugging. The updated browser check awaits CI.
- Verify #11 (push) passed, but Verify #12 (PR #2) reproduced the Skip to events focus failure. Discover now renders its skip link and focus target outside the async results boundary. The smoke test checks the first tabbable element, reverse-tab from a known header link, and Enter activation. Lint, typecheck and 15 unit tests passed. The local full build stopped at worker spawn EPERM, so browser verification remains pending on the PR.
- The owner’s latest PR log reached the Organizer check after passing discovery keyboard, responsive and stale-filter assertions. The browser test now verifies the synthetic session cookie, all three authenticated mock API requests and a visible, labelled Venue name field with a boolean browser assertion. Local lint, typecheck and 15 unit tests passed. An HTTP probe against a local production build verified sign-in prompting, cookie forwarding and the rendered field. The local build used temporary worker-thread settings and ran typecheck separately after the standard build hit spawn EPERM. Chrome did not expose a debugging port locally, so the updated browser assertions still require a CI run.

## Step 4 - Transactional inventory and realtime

The owner reported passing PR checks and merging Step 3. `step-4-reservations` starts at merge commit `aeffdc6`.

- Added `tests/concurrency/reservations.test.mjs` before implementation. It specifies 100 buyers for one reserved seat, six-seat atomicity, deferred seat projection checks, direct database uniqueness, forced outbox rollback, mixed-hold expiry and reclaim, fixed checkout grace, timely and late inventory confirmation, GA capacity across tiers, idempotency and ownership conflicts, and per-event buyer caps. Payment assertions cover inventory transitions only. Signed payment and order/ticket fulfillment are Step 5C.
- The first `npm run test:concurrency` attempt used the example test URLs and failed during fixture setup with `ECONNREFUSED 127.0.0.1:5432`.
- After test roles were configured, all nine cases seeded real PostgreSQL fixtures and failed on the pending reservation repository import. The inventory slice now passes ten tests, including the independent review regression for a checkout deadline extension racing a new hold on another event. Worker-role expiry, durable outbox rollback, lint, typecheck, and all 15 existing unit tests passed. The publishing/migration integration assertions passed. The existing account lifecycle integration case needs a local Redis URL.
- The existing D03 defaults are implemented as a one-time two-minute checkout extension, one live hold per event, and a configurable buyer-wide cap of two. Payment confirmation is an internal inventory operation. Step 5 must couple it transactionally to verified payment, order, and ticket writes.
- The durable inventory outbox has worker leases, retry backoff and Redis wakeups. An HTTP SSE stream reads durable revisions, reconciles missed wakeups from PostgreSQL, signals cursor resets, and reports sale-boundary changes. The Next.js seat picker supports reserved and GA selection, reconnect snapshots, stale/duplicate delta rejection, keyboard navigation and hold expiry. A hold submit with an unknown result can replay its original key and selection.
- The combined concurrency suite passed 11 tests on local PostgreSQL, including the SSE fallback and sale-boundary case. The Redis publish-and-subscribe test was skipped because no local Redis was available. `npm run test:integration` passed publication and discovery, with account lifecycle blocked on the missing Redis URL. Local lint, typecheck and all 15 unit tests passed.
- The built Next.js HTTP smoke check rendered 540 seats and verified snapshot and SSE proxying, cursor forwarding and upstream cancellation. The standard local build encountered worker spawn `EPERM`. The HTTP check used a temporary worker-thread build and the code passed separate typecheck. Chromium debugging did not start in the Windows runner, so browser reconnect and React render timings still require the profiling-enabled Verify job.
- Both implementation slices are in the worktree. Git could not create `.git/index.lock` from the restricted session. Local checkpoints remain pending. No changes were pushed.
- Windows PowerShell verification on December 4, 2026 passed all 12 concurrency tests with local Redis, including durable outbox leasing and event-specific Pub/Sub delivery. All three integration tests passed, including account lifecycle and PostgreSQL migration replay. Browser profiling and the local Git checkpoints remain pending.
- The profiling-enabled production build passed in Windows PowerShell. After adding a wait for the visible labelled Organizer venue-name field and failure diagnostics, the Windows Chrome E2E passed (1/1). It verified discovery and Organizer accessibility, filter freshness, reconnect behavior, and HTTP snapshot/SSE checks including upstream cancellation. Across 12 keyboard toggles on the 540-seat fixture, one distinct seat DOM node changed. Two-frame p95 was 35.30 ms and React commit p95 was 1.10 ms. The Step 4 local Git checkpoints remain pending.

### Step 5 payment scope

- Owner approved Stripe Checkout in test mode with live charging disabled. Step 5 can exercise Stripe test payments and signed webhooks. Real-money charging and production deployment remain outside the approved scope.

### Step 5 implementation

- Checkout and promo configuration use scoped API routes and PostgreSQL transactions. Quotes use the prices stored on the reservation. One order and promo claim can commit per hold. The organizer can configure promo limits, and the worker releases unused claims. The local price policy uses zero added fees and taxes and requires a positive payable total.
- The Stripe test adapter uses stable provider idempotency keys and verifies signed webhook bytes before parsing. The worker persists payment observations, sells the exact held inventory, redeems the promo, issues tickets and queues the receipt together. Late and extra captures go to refund recovery.
- Buyers can review checkout totals, open Stripe Checkout, view receipts, download private QR PNG passes and transfer a ticket to another verified account. Acceptance rotates the QR credential. The existing local mail capture worker writes queued receipt messages to disk.
- PostgreSQL migration replay and integration passed (3/3). The concurrency suite passed 19/19, including 500 checkout contenders for 100 promo slots, a forced fulfillment rollback, webhook deduplication, unknown Stripe Session creation, late refund recovery and QR rotation. The production dependency audit reported zero vulnerabilities.
- The production build and Chrome suite passed, including promo quota rejection, retry with the same idempotency key, hosted handoff, local expiry while polling was stalled, and authenticated QR download. The review regression verified that two workers can attach the same eligible Stripe Session without expiring it. The refund recovery test also verified the system audit entry.
- After the owner refreshed the test credentials and started the listener, Stripe accepted card-only Checkout Sessions with `allowed_payment_method_types`. The adapter disables Adaptive Pricing to preserve the quoted currency and total on the hosted page. [Stripe API change](https://docs.stripe.com/changelog/endive/2026-09-30/remove-payment-method-types-checkout-sessions)
- Stripe CLI fixtures completed two application-created sandbox Sessions. The signed timely callback marked the order paid and issued one ticket. Stripe refunded that test capture and the repeated refund returned the existing result. The worker automatically refunded the late capture after another buyer had reclaimed the seat, issued no ticket for the late capture and wrote one recovery audit entry. [Local checkout setup](LOCAL-DEVELOPMENT.md#step-5-test-checkout-and-wallet)
