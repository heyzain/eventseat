# EventSeat V3 architecture

Status: proposed for Step 0 approval. [Product specification](SPEC.md) governs scope. [Decisions](DECISIONS.md) identifies owner approvals and all provisional policies referenced below.

## Scope and deployment

V3 covers public discovery, organizer onboarding and event publishing, reserved seats and general admission (GA), purchase and promotions, ticket wallet and transfer, online gate admission, refunds, event changes, analytics and administration. The scope exclusions in SPEC §7 apply, including offline attendance, resale marketplace and multi-provider routing.

| Approach | Trade-off |
|---|---|
| Proposed single-region modular monolith, three long-running entrypoints | Same release and database with independently scaled web, API/SSE and worker processes. A same-origin proxy routes API, webhook and stream paths. API replicas own browser connections. Workers continue without web traffic. Requires operating the proxy, process health and connection budgets. |
| Hosted Next.js with long-running API/SSE and worker elsewhere | Managed frontend, with an additional network and routing boundary. Validate cookies, origin, raw webhook forwarding, proxy buffering and streaming timeouts. |
| Managed WebSockets or Vercel Functions WebSockets with durable workers elsewhere | Viable when connection limits, pricing and reconnect behavior fit. Adds a vendor boundary and retains the same snapshot protocol. |

Local execution uses disposable PostgreSQL and Redis services, a fake provider and a mail capture adapter. Production assumes one PostgreSQL writer, pooled bounded DB connections with separate budgets for API and workers, private Redis with TLS/ACL, and same-region services. Stream connections hold no DB connection. Evaluate HA, restore, scaling and proxy behavior before choosing a host. One migration runner has DDL rights. API/worker roles have narrow DML privileges. Keep schema changes compatible across rolling versions and stop writes during any incompatible migration approved by the owner.

| Owner | Responsibilities and cross-module contract |
|---|---|
| Stable Next.js 16.x App Router web | Public pages, authenticated shell, TanStack Query hooks, accessible SVG-first seat nodes with normalized state and memoized primitive props. Stable ID-based handlers, abort signals/deterministic keys, server-clock countdown, immediate submit lock. Use server-side public data reads where appropriate. Never access DB directly. |
| API identity and access | Session, users, organizations, membership/invites, staff and platform grants. Resource-level policy functions take a verified principal and authoritative tenant/event context. |
| API venues and events | Draft editing, immutable published layout and event inventory initialization, sale and entry windows, event transitions and discovery. |
| API inventory and realtime | Reservation lifecycle, seat/GA counters and public snapshots/deltas. Exposes transaction-scoped operations called by checkout and refunds. |
| API commerce | Pricing, checkout, promo quota, verified provider inbox, orders and financial state. Orchestrates fulfillment/refunds using a shared PostgreSQL transaction with inventory and tickets. |
| API tickets and admission | Wallet, delivery credentials, transfers, gate assignment validation and atomic check-in. |
| API operations and reporting | Administrative approvals, disputes, commission settings, refund requests, tenant-scoped analytics and append-only audit. Metrics read committed facts or idempotent projections. |
| Worker | PostgreSQL-backed expiry, payment/refund recovery, lifecycle scheduling, notifications and outbox delivery. Domain services share the API implementation and transaction contracts. Redis carries cache, rate-limit and wake-up/fanout signals. |

Layering follows UI → hook → HTTP controller → domain service → repository. Next route handlers, when needed as a web boundary, forward requests. Dedicated TypeScript API controllers verify transport shape and delegate. Domain modules own write methods, enforce policy, and share an explicit transaction context when one use case spans modules.

## Stripe Checkout integration

- Create a hosted Checkout Session in payment mode from the immutable order snapshot after checkout commits. Persist the Stripe account, test/live mode and Session ID, and attach the PaymentIntent ID when available. Correlate with an opaque internal payment attempt reference. Use stable Stripe idempotency keys for Session creation and refunds. Keep Stripe-side price-changing controls disabled.
- PostgreSQL governs the booking deadline. Reclaim inventory at the local deadline and enqueue expiry of the open Stripe Session. Disable expired-session recovery links. If the Session is already complete or creation was in flight, persist any returned reference, expire the Session if open and reconcile any capture. Use known IDs, verified webhook correlation or account-scoped provider evidence for unknown outcomes. Any unresolved mapping enters manual review. Start no new Session creation after the local deadline.
- Verify signed Stripe webhooks, retrieve provider state and validate the account, mode, Session/PaymentIntent mapping, paid status, amount and currency. Unpaid completion issues no tickets. If delayed methods are approved, process their verified events under the same deadline rules. Recover late or extra captures via Stripe refunds, leaving ticket fulfillment governed by the existing transaction rules. The browser return displays server-read order status.

[Stripe fulfillment](https://docs.stripe.com/checkout/fulfillment.md?ui=full-page) · [Session expiry](https://docs.stripe.com/api/checkout/sessions/expire) · [Refund creation](https://docs.stripe.com/api/refunds/create)

## Logical data model

Default IDs are opaque. Mutable rows carry timestamps and relevant version fields. Timestamps are UTC and presentation uses IANA time zones. Event-owned rows use composite foreign keys for event identity and organization-owned rows for tenant identity where multiple parents meet. Financial amounts use signed-checked integer minor units with explicit currency and bounded arithmetic. Published, financial and history records use restrictive deletion. Personal data retention and legal redaction policy await approval.

| Data | Fields, links and hard constraints |
|---|---|
| User, PlatformRoleGrant | Normalized unique email, password hash, email verification time, profile, status. Grant joins user to platform role/status with audit. |
| Session, AccountToken | User FK, hashed unique opaque credential, expiry, consumed/revoked times and purpose for verification/reset. Session rotation and revoke-on-reset. |
| Organization, OrganizationMember, OrganizationInvite | Org name/status/approval, provider account reference. Unique member (org,user), role and status. Invite carries org, inviter, normalized recipient, proposed role, token hash, expiry/status. Serialize ownership changes to retain an active owner. |
| Venue, VenueSection, VenueSeat, SeatMapVersion | Venue belongs to org and has city/timezone/status. Section has stable identity, stand label, seating mode and capacity. Seat has row/number unique within section, coordinates and accessibility. Version unique by venue/version, immutable published layout and referentially validated seat/GA identities; draft edits cannot change any pinned snapshot. Stand and row are logical groupings. |
| Event, EventStaffAssignment, Gate | Event belongs to org and venue, pins a same-venue version, has public metadata, schedule, sale/entry windows, status, currency and policy snapshot refs. Gate belongs to event. Unique assignment (event,user), active status, grant/revoke audit. |
| TicketTier, EventSeat, SeatAllocation | Tier belongs to event, has price/currency/color and optional sales limit with counters when set. Unique event/venue-seat, tier scoped to event. EventSeat has blocked flag, status projection, activeReservationId, heldUntil and revision. Allocation links same-event seat and reservation; HELD/SOLD/RELEASED, createdAt, closedAt and close reason. |
| EventInventory, GATierInventory | One aggregate capacity row per event/GA section, with reserved/sold counters and revision. Tier bucket unique by (event,section,tier), child counters and optional bucket cap. Aggregate enforces the section limit across all its tiers. If a ticket tier has a global sales limit, enforce via its own shared counters across reserved and GA. |
| Reservation, ReservationItem, ActiveHoldGuard | Reservation links verified buyer/event, hashed token if used, immutable quote basis and pricing policy versions, status, expiresAt and checkoutDeadlineAt. Item targets exactly one event seat or GA tier bucket and references the same event/tier. Seat quantity=1, GA quantity positive. Unique item per seat or bucket per reservation. Total 1–6 enforced server-side transactionally. Account guard serializes active hold creation for configurable account cap. |
| IdempotencyRecord | Unique (principal,operation,key), canonical input hash, resource ID and safe response metadata. Created with mutation, replay scoped and authorized. Provider jobs use distinct deterministic external keys. |
| Order, OrderItem | One order per reservation, buyer/event, immutable currency, subtotal/discount/fee/tax/total, quote and policy versions, buyer snapshot, status. Items retain same-event seat or GA bucket, quantity, tier, holder display data and allocated monetary components, including deterministic per-unit rounding for refunds. |
| Payment, WebhookEvent | Payment belongs to order with merchant/account context, adapter, provider IDs, amount/currency and lifecycle (CREATING, PENDING, CAPTURED, FAILED, CANCELED, REQUIRES_REVIEW dispositions as appropriate). Keep raw provider status and capture fact separate from fulfillment disposition. Unique Stripe Session and PaymentIntent IDs within account and mode and client request key. One live intent and one applied capture per order using filtered uniqueness. Distinct captured attempts remain recordable as unapplied money. Webhook unique (provider,providerEventId), or composite provider scope when IDs are account-local via namespaced provider identity. Persist verified receipt, safe encrypted/limited payload or normalized payload, receipt/processing status, retry/error and timestamps. |
| PromoCode, PromoUserUsage, PromoRedemption | Unique normalized code per event. Discount type/value, eligibility windows, max quota/per-user cap, reserved/redeemed counters and status. Usage unique (code,user) with corresponding bounds. One redemption per order, buyer/code/order FKs and deadline, redeemed/released timestamps. Release and redemption are terminal. |
| RefundRequest, Refund, RefundItem | Request belongs to order with requester, review/status and reason. Refund links order and payment with computed amount/currency, provider ref, deterministic key, state, reason and attempts. Items map affected tickets and allocated refund amounts. Sum of pending and successful refunds per payment cannot exceed captured amount; ticket cannot have two pending refund claims. Under proposed one-terminal-refund policy, a per-ticket unique claim covers PENDING and SUCCEEDED terminal-unit refund items. FAILED items remain in history outside the predicate. Financial adjustment for an unfulfilled payment may have zero ticket items. |
| Ticket, TicketTransfer, CheckIn | Ticket belongs to order item with unique (orderItemId,unitOrdinal), event and optional seat allocation, owner user, unique QR hash, credential key ID/version/nonce, status, issuedAt, checkedInAt. Transfer has from/to registered users, expiry/status and accept timestamp. Check-in has unique ticket, event, staff assignment, optional matching gate, timestamp and scan request key. |
| EventPolicyVersion, CommissionPolicyVersion, Dispute | Version sale/refund/transfer/entry/tax/fee policies and commission settings. Order refers to applicable version and financial snapshot. Dispute holds case/provider reference, order/payment, state, allowed operator and audit history. Organizer settlement references and reconciliation reports follow approved provider model. |
| InventoryRevision, InventoryDelta | One monotonic revision row per event. Deltas unique (event,revision), containing public batched changes for that committed revision. Retain a bounded replay window and support snapshot reset. |
| OutboxEvent, OutboxDelivery, AuditLog | Immutable event ID/type, aggregate/version, safe payload, creation time. Delivery unique (event,consumer), lease/fencing token, due time, attempts, status and last error. Audit stores actor or system identity, action, tenant/event/resource, request ID, timestamp and redacted before/after metadata. Append-only writes and restricted access. |

Core ERD is split by domain to keep related joins readable. The table specifies operational and policy relations as well.

~~~mermaid
erDiagram
  USER ||--o{ ORGANIZATION_MEMBER : joins
  ORGANIZATION ||--o{ ORGANIZATION_MEMBER : grants
  ORGANIZATION ||--o{ VENUE : owns
  ORGANIZATION ||--o{ EVENT : owns
  VENUE ||--o{ VENUE_SECTION : contains
  VENUE_SECTION ||--o{ VENUE_SEAT : contains
  VENUE ||--o{ SEAT_MAP_VERSION : versions
  SEAT_MAP_VERSION ||--o{ EVENT : pins
  EVENT ||--o{ EVENT_STAFF_ASSIGNMENT : scopes
  USER ||--o{ EVENT_STAFF_ASSIGNMENT : serves
  EVENT ||--o{ EVENT_SEAT : contains
  VENUE_SEAT ||--o{ EVENT_SEAT : identifies
  EVENT ||--o{ EVENT_INVENTORY : caps
  EVENT_INVENTORY ||--o{ GA_TIER_INVENTORY : groups
  EVENT ||--o{ TICKET_TIER : prices
  TICKET_TIER ||--o{ EVENT_SEAT : classifies
  TICKET_TIER ||--o{ GA_TIER_INVENTORY : classifies
~~~

~~~mermaid
erDiagram
  USER ||--o{ RESERVATION : requests
  EVENT ||--o{ RESERVATION : scopes
  RESERVATION ||--|{ RESERVATION_ITEM : contains
  RESERVATION ||--o{ SEAT_ALLOCATION : claims
  EVENT_SEAT ||--o{ SEAT_ALLOCATION : history
  RESERVATION ||--o| ORDER_RECORD : checks_out
  ORDER_RECORD ||--|{ ORDER_ITEM : contains
  ORDER_RECORD ||--o{ PAYMENT : attempts
  PAYMENT ||--o{ REFUND : returns
  ORDER_RECORD ||--o| PROMO_REDEMPTION : applies
  PROMO_CODE ||--o{ PROMO_REDEMPTION : counts
  ORDER_ITEM ||--o{ TICKET : fulfills
  USER ||--o{ TICKET : owns
  SEAT_ALLOCATION o|--o{ TICKET : ties
  TICKET ||--o{ TICKET_TRANSFER : history
  TICKET ||--o| CHECK_IN : admits
  REFUND ||--o{ REFUND_ITEM : itemizes
  TICKET ||--o{ REFUND_ITEM : affects
~~~

## Ownership, contention and constraints

- SeatAllocation is ownership truth. A partial unique index on eventSeatId WHERE closedAt IS NULL covers both HELD and SOLD. HELD requires open. RELEASED requires closed. SOLD can close only by authorized resale and retains historical SOLD and close reason. A deferred constraint trigger validates final allocation ↔ EventSeat projection parity on both tables. Open HELD means status HELD and matching reservation/deadline. Open SOLD means SOLD with null hold fields. No open claim means AVAILABLE or BLOCKED according to policy. Derive apparent expiry separately from persisted occupancy until reclaim. Freeze/reconcile unexpected mismatches and alert.
- One live ticket per reserved seat (partial unique index on event seat for ACTIVE or TRANSFER_PENDING, including checked-in active tickets). Revocation and closing a sold allocation for resale share one transaction. Ticket identity and check-in history survive release. Additional partial unique indexes enforce one pending transfer per ticket, one active payment attempt per order, and one pending refund claim per ticket. Review migrations for predicates, status checks and scoped FKs. Expiry comparisons live in transactions.
- For GA use guarded counter updates on section, bucket and optional tier caps with nonnegative counts and reserved + sold ≤ capacity. Reservation and Order items reference exact buckets. Counter changes are made once behind status transitions. Reconcile aggregates against item/status facts and flag drift. Promo does the same with global and per-user rows, including conditional increment and quota checks. Published capacity cannot drop below consumed capacity, and price updates affect future quotes only.
- Lock graph for a booking write: lock event row in shared mode for stable policy and sale status (exclusive for lifecycle/edit), then actor authorization/active-hold guard when applicable, then sorted reservation roots (including discovered stale claims), sorted orders/payments, sorted inventory rows by fixed table rank and ID (seats → GA sections → GA buckets → tier caps), sorted promo codes → promo user usage, sorted tickets and their transfer/refund children, finally the separate revision row. Lock timestamp captured after required business locks using PostgreSQL wall clock. Event/permission revocation paths use the same lock convention; never upgrade the event lock. Repository methods acquire subsets in this order. Process one event per business transaction. Inbox and outbox leases are claimed in short separate transactions.
- Discover reclaim candidates before taking root locks, including intersecting seats, GA buckets or exhausted promo codes. Lock and revalidate the expanded set, including every item and promo claim of each reservation affected. If another candidate appears after locks are taken, roll back and restart with the expanded set. Never wait on a newly discovered root while holding a child. Worker uses the same release operation with bounded batches and SKIP LOCKED for candidate claims outside business transactions. Lock timeouts/deadlock/serialization failures get bounded retry with jitter and the same idempotency key. Inventory contention returns conflict, exhaustion of infrastructure retry returns retryable service failure. Tune candidate limits from load evidence.
- Reclaim runs release of the old whole hold and creation of the new hold inside one transaction. A failed new selection rolls both back. Independent periodic sweeps still make expired inventory visible. On-demand reclaim for GA/promo can run separately in bounded transactions before retry when there are many stale reservations. The hold cap counts currently live reservations under the requesting account guard. Releasing another buyer’s claim decreases that buyer’s live count.

## State machines and failure boundaries

| Workflow | State transition and atomic boundary | Failure and recovery |
|---|---|---|
| Event lifecycle | DRAFT → PUBLISHED → ON_SALE → SALES_CLOSED → COMPLETED. ON_SALE ↔ SALES_PAUSED within the configured window. Pre-completion event may POSTPONE or CANCEL if authorized. Rescheduling returns a postponed event to a schedule-derived published/sale state after validation. Publishing generates inventory and stores event snapshot atomically. Use event-row locks to serialize policy changes with mutations, and time windows for request-time enforcement when scheduler lags. | Cancellation immediately makes scans and new bookings invalid. Durable event work fans out release/refunds/notifications in idempotent chunks. Postponement behavior awaits policy. |
| Hold | Check sale, verified buyer, 1–6 unique units, account cap, scoped inventory and trusted quote inputs. In T1 lock, revalidate/reclaim, insert ACTIVE reservation/items and open HELD seat claims, reserve GA/tier units, set expiresAt = DB clock + 10 minutes, reset projection and write revision/delta/outbox. Return after commit. | Any unavailable unit rolls back all writes. Idempotent retry returns same hold and deadline. Token, if retained, is returned securely using keyed derivation with per-row nonce/version or equivalent controlled replay. Buyer session remains mandatory. |
| Release and expiry | ACTIVE → EXPIRED at now ≥ expiresAt, or RELEASED/CANCELED on authorized cancel. CHECKOUT_PENDING uses checkoutDeadlineAt for expiry. Under same lock graph, verify current state/deadline, close HELD claims, update all inventory and promo counters, transition order if needed, and write delta/outbox. | Repeated expiry or cancel does nothing after terminal transition. Expiry of the open Stripe Session is queued after DB commit. Worker restart can replay. SOLD inventory stays sold until authorized refund/resale workflow. |
| Checkout | T2 checks ACTIVE and strict time boundary, computes immutable same-currency quote, and writes order, items, idempotency record, RESERVED redemption/counters, Stripe payment attempt and durable Session creation command. ACTIVE → CHECKOUT_PENDING with one fixed, finite deadline. Update HELD projections to deadline. Identical key replays; same key/different payload conflicts; another key for the same hold returns existing checkout only if equivalent, otherwise conflicts. | Stripe Checkout Session creation runs after commit, with stable merchant idempotency key and lookup after unknown outcome. PostgreSQL has the provider mapping or recoverable merchant reference before the request. Recheck eligibility before dispatch and again before exposing hosted checkout. Expiry can still race an in-flight external call. Persist any returned Session even after expiry, expire it if open and reconcile when the create outcome is unknown or expiry saw no Session. Never expose the Checkout URL after the booking deadline. Terminal provider failure/cancel releases the hold and promo in one DB transaction. Transient failure stays pending to reconciliation/deadline. Redirect displays server-read status. |
| Verified payment | Verify signature on bounded raw bytes before trusting payload. Persist dedup inbox and work before ACK. Worker validates merchant account, intent/order mapping, amount/currency and final paid status. T3 locks and checks CHECKOUT_PENDING, now < deadline, applicable event eligibility and all held allocations. Same allocations HELD → SOLD, GA/tier reserved → sold, reservation CONFIRMED, order PAID, payment CAPTURED, tickets issued exactly once by item/ordinal, promo RESERVED → REDEEMED, inbox processed and outbox/delta written together. | Crash before commit rolls back fulfillment and leaves replayable inbox. Crash after commit yields no additional tickets. Conflicting/out-of-order observations are reconciled with provider; delayed failures cannot regress confirmed payment. Duplicate provider events and distinct events for one payment both deduplicate business effects. |
| Late or ineligible capture | Once deadline has passed or ownership/eligibility changed, record captured money and order REQUIRES_REVIEW in T4, preserve any newer claims, release remaining old holds/promo idempotently, and enqueue payment-specific void/refund or manual review. Use processing-time eligibility under lock as proposed in decisions. If a different payment already fulfilled this order, leave order/ticket state unchanged and recover the extra capture by payment ID. | No ticket issued from T4. Timeout uses provider lookup before any resend. New allocations remain untouched. Amount/currency/account mismatch is quarantined for investigation with no fulfillment. |
| Refund | Eligible buyer submits request; authorized operator/policy approves. T5 locks booking and tickets, validates available refundable amount and admission/transfer eligibility, reserves refund balance and target ticket claims, records PENDING refund and command. Provider call after commit. T6 records verified success and payment/order partial/full totals, invalidates tickets, cancels pending transfer and optionally releases sold inventory according to approved resale policy. Audit and outbox in each transaction. | Verified failure releases pending claims and keeps financial/ticket state consistent. Unknown/partial provider response remains pending reconciliation. A pending approved refund blocks scan and transfer for affected units under proposed policy. Keep historical check-ins and default to retaining redeemed quota and sold inventory. Provider-reported adjustments without ticket mapping require review. |
| Transfer | ACTIVE → TRANSFER_PENDING with one live invitation tied to registered intended user. Accept locks ticket/transfer, checks current owner, recipient, deadline, no check-in or refund pending, revokes old credential, rotates version/hash and returns ACTIVE to new owner in one transaction. Decline/cancel/expiry returns ACTIVE with same owner. | A concurrent refund/check-in uses same ticket lock. Proposed policy lets current owner check in during pending transfer, canceling invitation atomically. Acceptance after scan fails. QR proof reads current hash after taking lock. |
| Check-in | Resolve gate/event, validate active assignment and entry window under lock, check current credential, event, paid ticket and no invalidating state. Conditional update WHERE checkedInAt IS NULL and unique CheckIn insert commit together. Update entry count from committed check-ins. One request key replays its recorded outcome to authorized same caller. | Different gate/request on same ticket gets ALREADY SCANNED after winner commits. Connection loss shows NOT VERIFIED and may retry same request key. Camera denial uses rate-limited manual credential. No offline success. |

Ticket QR is an opaque high-entropy credential derived with a server-managed versioned key from ticket ID, unique nonce and credential version. Store hash for verification and limited metadata for authenticated regeneration of wallet/PDF. Compare hash safely, rotate on transfer/revocation, and plan key rotation with retained keys for still-valid tickets. Dedicated manual code should be equivalently unguessable, with strict throttling. Use private cache headers, no credential in URL or logs, and email authenticated links rather than raw QR credentials. Receipt and notification delivery failure leaves fulfillment intact.

## Realtime and durable recovery

1. Each inventory write appends a public delta and outbox event in the same transaction. Event sale eligibility, pricing and tier edits either use this revision stream with a snapshot invalidation delta or publish the full revised fields in it. Increment event revision by locking its row at the final write step. Rolled-back revisions are never visible. Publish one event batch per revision, with section filters applied client-side unless the transport can preserve contiguous event revision semantics.
2. Repeatable-read snapshot returns seat and GA projection, prices, revision and DB time from a consistent read. Public payload omits actor, ownership identity, tokens and payment data. Snapshot and SSE require event visibility. An authenticated hold/order status endpoint supplies buyer-specific details separately.
3. API subscribes before catching up durable revisions from the client cursor, buffers wakeups, then drains later revisions. SSE ID is event revision. On reconnect, initial client takes a fresh authoritative snapshot, subscribes with its cursor, ignores duplicates and refreshes on reset/gap. Periodic DB watermark checks with bounded batching catch a lost final Redis signal. Heartbeat, proxy no-buffering, connection quotas, retry jitter and stalled-client disconnects protect capacity. Keep stale/reconnecting state until reconciliation succeeds. Server rejects conflicting booking regardless of displayed state.
4. Claim due outbox deliveries with a lease and fencing token. External effect after claim commit, finalize with lease token, retry with backoff, then dead-letter and alert. Idempotent adapters/projections tolerate replay, including Redis publish duplication. For provider operations use stable recipient-side idempotency and lookup. Where email lacks provider dedup, repeated delivery after crash is possible. Never use delivery success as financial truth.
5. Run sweeps for expiry, pending intents, unmatched provider payments, ambiguous refunds, stale transfer and delivery leases, and projection consistency. Repair projections from locked sources with audit. Quarantine ambiguous financial states and alert. Migrations, backups/PITR, restore rehearsal, readiness checks and graceful drain are release tasks.

## Security and verification boundaries

Use permission-scoped queries for interactive routes, jobs, exports and private streams. Deny inactive memberships/assignments and suspended actors. Filter public event fields explicitly. Apply secure HTTP-only cookies, Origin/CSRF protection, adaptive password hashing, one-time reset/verification, least-privilege staff access and sensitive-action reauthentication. Validate untrusted layouts, images and URLs, bound request sizes, and escape output. Never cache user/tenant output in shared Next.js caches. Rate-limit login, hold, promo and scan by relevant principal plus verified proxy IP. Use local emergency limits or reject abuse-sensitive requests during Redis loss; DB invariants and hard caps still apply. Log correlation IDs and outcomes, strip payment/QR/PII, rotate secrets and exercise tenant-denial tests.

Report captured eligible order gross, successful refunds, fee/commission components and net with currency and time range, using policy-defined accounting. Pending amounts remain visible as separate operational figures. Gate count comes from distinct committed check-ins. Analytics can lag and should expose freshness. [Acceptance matrix](ACCEPTANCE-MATRIX.md) defines the tests and evidence.


### Additional lifecycle and record relationships

- Payment attempt: CREATING → PENDING → CAPTURED or FAILED/CANCELED on verified observations. Late CAPTURED remains possible after a local cancellation intent. Store capture and recovery disposition together, preserve an applied capture, and use Refund history for money returned.
- Order: PENDING_PAYMENT → PAID → PARTIALLY_REFUNDED → REFUNDED, with direct full refund allowed. Pre-fulfillment terminal branches are PAYMENT_FAILED or CANCELED. Unexpected pre-fulfillment capture enters REQUIRES_REVIEW with durable compensation. Operator resolution records whether money was returned, independently of ticket issuance.
- Refund: PENDING → SUCCEEDED or FAILED only after verified provider outcome. Unknown outcomes remain pending. Retry the same uncertain operation with the same merchant key. New attempts after confirmed failure require a fresh eligibility check.
- Ticket transfer: PENDING → ACCEPTED, DECLINED, CANCELED or EXPIRED. Ticket admission is a one-way check-in record, with invalidation represented independently by ticket status and history.

~~~mermaid
erDiagram
  USER ||--o{ SESSION : authenticates
  USER ||--o{ ACCOUNT_TOKEN : verifies
  USER ||--o{ PLATFORM_ROLE_GRANT : holds
  ORGANIZATION ||--o{ ORGANIZATION_INVITE : invites
  USER ||--o| ACTIVE_HOLD_GUARD : serializes
  EVENT ||--o{ GATE : contains
  GATE o|--o{ CHECK_IN : locates
  EVENT_STAFF_ASSIGNMENT ||--o{ CHECK_IN : authorizes
  EVENT ||--o{ PROMO_CODE : offers
  PROMO_CODE ||--o{ PROMO_USER_USAGE : counts
  USER ||--o{ PROMO_USER_USAGE : consumes
  EVENT ||--|| INVENTORY_REVISION : versions
  INVENTORY_REVISION ||--o{ INVENTORY_DELTA : advances
  OUTBOX_EVENT ||--o{ OUTBOX_DELIVERY : schedules
~~~

~~~mermaid
erDiagram
  EVENT ||--o{ EVENT_POLICY_VERSION : versions
  EVENT_POLICY_VERSION ||--o{ ORDER_RECORD : governs
  COMMISSION_POLICY_VERSION ||--o{ ORDER_RECORD : prices
  ORDER_RECORD ||--o{ REFUND_REQUEST : requests
  REFUND_REQUEST o|--o{ REFUND : authorizes
  ORDER_RECORD ||--o{ DISPUTE : investigates
  PAYMENT o|--o{ WEBHOOK_EVENT : maps
  USER ||--o{ IDEMPOTENCY_RECORD : scopes
  USER o|--o{ AUDIT_LOG : acts
  ORGANIZATION o|--o{ AUDIT_LOG : scopes
  EVENT_SEAT o|--o{ RESERVATION_ITEM : selects
  GA_TIER_INVENTORY o|--o{ RESERVATION_ITEM : selects
  EVENT_SEAT o|--o{ ORDER_ITEM : prices
  GA_TIER_INVENTORY o|--o{ ORDER_ITEM : prices
~~~

## Authorization contracts and unresolved risks

| Caller | Request-time authority |
|---|---|
| Guest | Published discovery/details and public event inventory state. No private customer, hold or operational data. |
| Verified attendee | Own holds and purchase orders. Wallet/PDF and transfer rights follow current ticket owner, while refund initiation follows approved purchase policy. Requests for another user's resource receive scoped not-found. |
| Organizer | Active membership plus resource-scoped permission, verified against event/organization FKs. Suspended organization handling follows D04/D09. Restrict team, finance, refund and staff actions separately. |
| Gate staff | Active event assignment and valid gate. See only admission result and scoped entry counts. No price, owner profile, payment or management access. |
| Super admin | Active platform grant and explicit action permission. Audit approvals, suspension, dispute and commission actions. Return minimal financial data. |
| Provider and internal jobs | Provider signing key and merchant verification for webhook transport. Worker acts as explicit system actor scoped to verified command references. Neither path acquires human permissions implicitly. |

Private endpoints return 401 without a valid session, 403 for an authenticated caller lacking an action grant in an otherwise visible scope, or 404 for foreign private resource IDs. Scanner outcomes reveal duplicate status only in an authorized matching event. Sensitive streamed data is unnecessary for the initial inventory stream.

| Risk | Control and verification |
|---|---|
| Invalid provider event, duplicate captures or refund ambiguity | Raw signature verification, merchant mapping, amount/currency match, durable reconciliation and per-payment idempotency. Blocking evidence in AC-05, 06 and 10. |
| Tenant discovery through identifiers, aggregate views, shared cache or exports | Composite FKs, domain-scoped guards, private response headers and denial tests across action types in AC-01. |
| Hold hoarding, promo guessing and QR credential leakage | Account guard, verified principal and separate rate limits, least-privilege wallet and scanner, no token logging, QR rotation and secret retention controls. AC-08, 09, 14 and 17. |
| Hot event revision or GA row contention | Bounded DB queues/transactions, fixed lock order, pooled connections and metrics for lock waits, deadlocks, stale sweeps and p95. Measure before changing revision granularity. AC-02, 07, 15 and 16. |
| Provider, worker or stream outage misreported as success | Distinct pending/reconnecting/network-error states, leases and replay, settlement reconciliation and staged failure drills. AC-06, 11 and 14. |
