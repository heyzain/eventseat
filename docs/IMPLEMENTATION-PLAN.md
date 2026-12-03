# EventSeat V3 implementation plan

Status: Step 0 draft awaiting approval. Goal: deliver the V3 publish → reserve → pay → ticket → scan workflow and its organizer/admin operations with evidence for all 17 criteria. Architecture: Stable Next.js 16.x App Router, dedicated TypeScript modular API and worker, PostgreSQL/Drizzle, Redis-supported SSE and Stripe-hosted Checkout. Sources: [spec](SPEC.md), [architecture](ARCHITECTURE.md), [decisions](DECISIONS.md), [matrix](ACCEPTANCE-MATRIX.md), [execution playbook](AI-EXECUTION-PLAYBOOK.md).

## Execution contract

- Before each code slice, state affected files, migration effects, transitions and edge cases. Work one slice at a time with one coding lead. For critical paths write a failing real PostgreSQL integration or concurrency test, run and record the expected failure, implement, rerun and independently review the spec and security implications.
- Proposed layout: apps/web for Next.js pages and hooks, apps/api for HTTP and SSE entrypoint, apps/worker for job execution, packages/core/src for domain modules and repository ports, packages/db for Drizzle repositories/migrations, packages/contracts for DTOs/errors. Keep payment adapter and verification fixtures under commerce. Tests use tests/unit, tests/integration, tests/concurrency, tests/e2e and tests/load.
- Introduce reproducible commands in Step 1: npm ci, npm run lint, npm run typecheck, npm run build, npm run test:unit, npm run test:integration, npm run test:concurrency, npm run test:e2e, npm run test:load, npm run db:migrate and npm run smoke. Suites accept explicit file filters and publish outputs named in the matrix. Migration/reset runs only against named disposable DBs at local gates.
- Use PostgreSQL invariants, 10-minute holds and 1–6 units, integer minor units, immutable snapshots, event-scoped admission and append-only audit. Verify UI loading, empty, error, expired and reconnecting states where applicable. Technical slices may be completed before the relevant missing visual approval.
- Before each planned local commit, review scope/diff, run relevant fresh commands and migration validation, resolve blocking findings, and record checks or an applicability explanation. Check git status, git diff --check and staged diff, stage explicit paths, use checkpoint message, then record hash/evidence in PROGRESS. Use a subsequent scoped docs update for the hash where necessary. No automatic push, merge, deploy or release.
- Review focus: expired multi-item claim discovered during lock acquisition (4A–4B); lost final SSE wakeup (4C); provider intent created after cancellation (5B); duplicate capture with distinct payment ID (5C); repeat refund on already-refunded ticket and scan collision (6B). Add these tests to the same slices.

## Step 0 — Architecture freeze

- [ ] 0A Review the five docs, decisions D01–D09 and builder check. Resolve design assumptions sufficient to start Step 1 and record any explicitly deferred approval with its gate.
- [ ] 0B Verify docs-only diff and matrix count. After explicit approval, checkpoint `docs: approve EventSeat V3 architecture and execution plan`. Stage the five docs. The pre-existing playbook can be staged only if its inclusion is approved.

## Step 1 — Scaffold and foundation

| Task | Files and interface | Test and gate | Local checkpoint |
|---|---|---|---|
| 1A Packages and local harness | package.json, lockfile, tsconfig, apps/{web,api,worker}, packages/{core,db,contracts}, compose.yaml, .env.example, CI. Expose web/API health and worker readiness. | Verify the latest supported stable Next.js 16.x patch and matching dependencies/advisories before pinning. Clean Windows/CI install, services start, health URLs, strict typecheck/lint/build and harness commands pass. Audit diff for secrets and environment safety. | chore: scaffold EventSeat workspace and test infrastructure |
| 1B Foundational schema | packages/db/src/schema/{identity,venue,events}.ts, migrations and test fixtures. Create foundational tables, restrictive scoped FKs, migration runner and role separation. Add operational schema per feature as needed. | tests/integration/schema.test.mjs verifies migration from empty and replay on disposable PostgreSQL, required keys, cross-tenant FK rejection and constraints. Review DDL, generated SQL and read/write privilege separation. | feat(db): add foundational schema and migrations |

## Step 2 — Identity and scoped permissions

| Task | Files and interface | Test and gate | Local checkpoint |
|---|---|---|---|
| 2A Sessions and accounts | packages/core/src/identity, apps/api/src/routes/auth.ts, apps/web/app/(auth), mail capture worker. Define signUp, verifyEmail, signIn, resetPassword and resolveSession. | tests/integration/auth.test.ts covers one-time expiry/reset, session rotation/revocation, CSRF, enumeration and rate limits, plus accessibility of account forms. Review secret handling and cookie behavior. | feat(auth): implement secure account authentication |
| 2B Organization and role guards | packages/core/src/access, apps/api/src/routes/{organizations,staff}.ts, packages/db audit/membership schema. Define requireOrganizationPermission and requireEventAssignment. | AC-01 first denial tests across list/detail/mutation/export and revoked assignments. Include owner/membership concurrency, scoped grants, invitations and audit. Independently review tenant boundaries. | feat(authz): enforce organization and event permissions |

## Step 3 — Organizer publishing and discovery

| Task | Files and interface | Test and gate | Local checkpoint |
|---|---|---|---|
| 3A Venue versioning | packages/core/src/venues, apps/api/src/routes/venues.ts, packages/db venue repos. Implement saveDraftLayout and publishLayoutVersion. | tests/integration/venue-versions.test.ts rejects duplicate seats and invalid coordinates/tier links and proves version immutability. Review cross-org and published map edit restrictions. | feat(venues): version organizer seat maps |
| 3B Event setup and publishing | packages/core/src/events, apps/api/src/routes/events.ts, packages/db event inventory migrations. Implement publishEvent and sale lifecycle, with tier capacity and promo configuration boundary. | tests/integration/publishing.test.ts validates schedules, belonging, publish concurrency, independent inventories and protected edits. Apply approved scoped policies. | feat(events): publish event inventory and sale schedules |
| 3C Organizer setup UI | apps/web/app/organizer, organizer hooks and components. Wizard, layouts, GA/tier configuration, validation checklist and staff assignment inputs. | tests/e2e/organizer.spec.ts completes valid and invalid setup with keyboard/focus checks. Review approved #5 for visual work and verify tenant state. | feat(organizer): build event setup and venue editor |
| 3D Discover and details | apps/web/app/(public), discovery hooks, public event DTOs. Search/filter/pagination and scheduled display. | tests/e2e/discovery.spec.ts exercises rapid filters and stale responses, statuses, mobile and reference #1. | feat(discovery): build event discovery and filters |

## Step 4 — Transactional inventory and realtime

| Task | Files and interface | Test and gate | Local checkpoint |
|---|---|---|---|
| 4A Reserved seats and lifecycle | packages/core/src/inventory/{hold,release}.ts, packages/db reservation/allocation repos and DDL, apps/api/src/routes/reservations.ts. reserve(input, principal, key), releaseReservation and expireReservation. | AC-02/03/04/16 red first. Prove partial uniqueness, deferred projection parity, all-or-nothing six units, expiry boundary, reclaim interleavings and crash rollback. Start 100 contenders, run 1,000 at release. Add signed provider overlap with 5C. | feat(reservations): enforce exclusive seat holds and expiry |
| 4B GA and caps | packages/core/src/inventory/ga.ts, packages/db GA counters and account guard, apps/worker/src/jobs/expire-holds.ts. Reserve/release with section and tier checks. | AC-07 and AC-14. Cover mixed input per D04, one stale root covering multiple counters/seats, two tier buckets over one section, cap protection and worker replay. Review lock ordering and plans. | feat(inventory): enforce GA capacity and hold caps |
| 4C Durable deltas and SSE | packages/db revision/outbox schema, apps/api/src/routes/inventory-stream.ts, apps/worker/src/jobs/publish-inventory.ts. readSnapshot(event), stream(event,cursor) and drain revisions. | AC-11/14. No tail loss after Redis outage. Verify snapshot/cursor gap, duplicates, stale updates, reconnect, proxy and memory bounds. | feat(realtime): synchronize inventory snapshots and deltas |
| 4D Seat picker | apps/web/app/events/[eventId]/tickets, apps/web/src/features/seat-map. Bind normalized map and server countdown, GA mode, pan/zoom, status feedback and mobile bottom action. | AC-12, #2 visual, keyboard/accessibility plus profile at 500+ seats and compare invalidations. | feat(seats): build accessible live seat selection |

## Step 5 — Checkout, promos, payments and wallet

| Task | Files and interface | Test and gate | Local checkpoint |
|---|---|---|---|
| 5A Quote, order and promo | packages/core/src/commerce/{pricing,checkout,promos}.ts, packages/db commerce repos/migrations, apps/api/src/routes/checkout.ts. previewPromo, createCheckout and releasePromo. | AC-04/17. Begin with pricing/rounding and order idempotency tests, then real 500/100 quota, per-user cap and lazy/sweep release. Review checkout lock ordering and immutable money. | feat(checkout): implement idempotent checkout and promos |
| 5B Stripe Checkout and webhook inbox | packages/core/src/commerce/provider/stripe, apps/api/src/routes/webhooks.ts, apps/worker/src/jobs/{create-payment,reconcile-payment}.ts. createCheckoutSession, retrieveCheckoutSession, expireCheckoutSession, verifyWebhook and enqueueVerifiedEvent. | Local fake and Stripe test mode. Test raw-body signature, unpaid completion, account/mode mismatch, late Session creation and explicit expiry, unknown create outcome and idempotent requests. Verify expired checkout URLs are withheld. | feat(payments): add Stripe Checkout and verified webhook inbox |
| 5C Fulfillment and compensation | packages/core/src/commerce/fulfillment.ts, packages/core/src/tickets/issue.ts, worker finalization and refund recovery jobs. fulfillVerifiedPayment and recoverUnappliedCapture. | AC-05/06/14/16/17. Replay 10 callbacks, distinct provider events, extra capture, expiry/reclaim collision, invalid amounts and crash around commit. Check same-allocation sale, ticket uniqueness and money conservation. | feat(payments): finalize tickets and recover late captures |
| 5D Checkout UI | apps/web/app/checkout, checkout hooks and provider handoff states. | tests/e2e/checkout.spec.ts validates replay and expiry states, no duplicate submits, promo quota rejection and adjusted totals reconfirmation, hosted payment handoff, reference #3. | feat(checkout): build pricing and payment screens |
| 5E Wallet, receipts and transfers | packages/core/src/tickets/{wallet,transfer,credential}.ts, apps/api/src/routes/tickets.ts, apps/web/app/my-tickets, notification worker. listWallet, downloadTicket, startTransfer and acceptTransfer. | AC-09/14. Recipient proof, permissions, old QR rejection, terminal transitions, deterministic idempotency, email retry and accessible #4 UI. Extend scan race in 6A. | feat(tickets): add ticket wallet and QR transfer |

## Step 6 — Admission, refunds and operations

| Task | Files and interface | Test and gate | Local checkpoint |
|---|---|---|---|
| 6A Scanner | packages/core/src/admission/check-in.ts, apps/api/src/routes/check-in.ts, apps/web/app/gate. checkIn(event, gate, credential, key), camera and manual inputs. | AC-08/09/12. Red dual-gate, transfer, assignment, QR rotation and replay tests. Test mobile camera permissions and network failure under approved #6. | feat(scanner): enforce atomic gate check-in |
| 6B Refund and event changes | packages/core/src/commerce/refunds.ts, events/lifecycle.ts, refund/cancellation jobs, apps/web/app/organizer refund controls. requestRefund, approveRefund, finalizeRefund, cancelEvent and postponeEvent. | AC-10/14. Partial/full and repeat refund, unknown outcomes, scan collision, sold inventory policy, cancellation fanout/resume and postponement notifications. Independent money and audit review. | feat(operations): add refunds and event lifecycle recovery |
| 6C Reports and administration | packages/core/src/{reporting,admin}, apps/api/src/routes/{reports,admin}.ts, apps/web/app/{organizer,admin}. Revenue, fees, refund, promo, attendance, organizer approval, commission and dispute views. | AC-01/12. Scoped aggregates, correct financial classification and entry count, auditable admin actions, role denials and fresh dashboard states. | feat(operations): add tenant reports and platform administration |

## Step 7 — Release candidate evidence

| Task | Files | Gate | Local checkpoint |
|---|---|---|---|
| 7A Full matrix and workload | tests/e2e/{purchase,smoke}.spec.ts, tests/load, acceptance/progress docs. | All 17 checks with actual outputs. Exercise Stripe test mode, 1,000 seat attempts, 500/100 promo, outage/worker recovery, tenant/scan risks, dependency audit, lint/typecheck/build and staged connection/SLO measurements. Fresh whole-branch security and spec review. | test: verify EventSeat V3 release acceptance gates |
| 7B Restore and release recommendation | docs/RELEASE-VERIFICATION.md and operational runbooks. | Rehearse migrations, restore, rollback, reconciliation and alert response in disposable/approved staging. Record open risks, SLO results and GO/NO-GO. Production release remains a separate owner action. | docs: publish verified release readiness report |

