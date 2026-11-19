# EventSeat V3 — Product & Functional Specification

## 1. Product Definition: EventSeat Kya Hai?

**EventSeat** ek high-concurrency, multi-tenant live event ticketing platform hai (concerts, cricket matches, theater shows, festivals ke liye) jahan organizers events manage karte hain, attendees real-time tickets purchase karte hain, aur gate staff secure QR-based check-ins perform karta hai.

Platform 4 major workflows support karega:

- **Organizers:** Apni organizations, venues, interactive seat maps (stands, sections, rows, tiers, capacity), ticket pricing, promo codes aur events configure karenge. Live ticket sales monitor karenge, refunds/cancellations manage karenge aur gate staff assign karenge.
- **Attendees (Users):** Events browse/search karenge, real-time seat availability dekhenge, reserved seats ya general-admission tickets select karenge, maximum 6 tickets ko 10-minute temporary hold par rakhenge, promo codes apply karenge, secure payment karenge, aur QR-based tickets receive/manage/transfer karenge.
- **Gate Staff / Scanners:** Sirf assigned events ke tickets verify karenge, QR scan karke check-in mark karenge, duplicate/invalid tickets reject karenge, aur live entry count dekhenge.
- **Super Admin:** Organizer approvals, platform settings, commission policies, suspicious activity, disputes aur platform-level operations manage karega.

### A. Supported Ticketing Models

**1. Reserved Seating**

- User interactive seat map par individual seats select karega.
- Each physical seat ki unique identity hogi: `Section → Row → Seat Number`.
- Har event ki apni independent seat inventory hogi.
- Ek event mein same seat par simultaneously sirf ek active allocation ho sakti hai.
- Seats ke different pricing tiers honge: VIP, Premium, General etc.
- Real-time states: `AVAILABLE`, `HELD`, `SOLD`, `BLOCKED`.
- Seat ownership PostgreSQL transactions aur database uniqueness constraints se enforce hogi, sirf Redis locks se nahi.

**2. General Admission (GA)**

- Standing areas ya non-numbered sections ke liye.
- Individual seats ke bajaye fixed ticket capacity hogi.
- Example: General Standing capacity 2,000.
- System available, reserved aur sold quantity atomically manage karega.
- Concurrent reservations ke bawajood capacity exceed nahi ho sakti.
- Expired holds capacity dobara available karenge.

### B. Core Platform Capabilities

1. Multi-organization management with strict data isolation.
2. User authentication, email verification aur role-based access.
3. Venue creation with interactive section/row/seat builder.
4. Event creation, publishing aur sale scheduling.
5. Ticket tiers, pricing, fees, tax configuration aur promo codes.
6. Live seat/quantity reservation with a 10-minute hold.
7. Database-enforced exclusive seat allocation and safe expiration recovery.
8. Race-free checkout and secure payment processing.
9. Atomic promo code reservations, redemption limits aur quota recovery.
10. Unique QR-based ticket generation, download aur transfer.
11. Live gate scanning with duplicate-entry prevention.
12. Refunds, cancellations aur event postponements.
13. Real-time availability with reconnect synchronization.
14. Live sales analytics aur entry monitoring.
15. Audit logs, rate limiting, bot protection aur background recovery.

---

## 2. User Roles & RBAC Matrix (Kis Ne Kya Karna Hai)

System mein **4 primary roles** honge. Organizational membership aur event assignment ke through permissions further scope hongi.

| Role | Kya Kar Sakta Hai (Permissions) | Kya NAHI Kar Sakta (Security Boundaries) |
|---|---|---|
| **1. Super Admin** | Organizers approve/suspend karna, global commission policies manage karna, platform analytics dekhna, refunds/disputes investigate karna, suspicious events review karna, audit logs access karna. | User passwords, raw payment credentials ya unnecessary private financial information access nahi kar sakta. |
| **2. Event Organizer** | Organization create/manage karna, team invite karna, venues & seat maps configure karna, events publish karna, pricing tiers, capacity aur promo codes set karna, sales/refunds manage karna, analytics dekhna, gate staff assign karna. | Dusri organization ke events, revenue, attendee information, tickets ya settings access nahi kar sakta. |
| **3. Gate Staff** | Sirf assigned event ke QR tickets scan/verify karna, successful check-in mark karna, rejection reason aur live entry count dekhna. | Ticket price change, refunds issue, tickets generate, organizer settings edit, ya unassigned events ke tickets verify nahi kar sakta. |
| **4. Attendee (Buyer)** | Events browse karna, tickets hold/purchase karna, promo apply karna, order history dekhna, QR tickets download/transfer karna, eligible refunds request karna. | Expired holds par checkout, client-side price override, other users ke tickets access, duplicate-entry ya hold/promo limits bypass nahi kar sakta. |

### A. Authentication & Account Management

- Email/password signup aur login.
- Email verification.
- Forgot/reset password.
- Secure session management, logout aur session expiry.
- Account profile update.
- Login, signup aur password reset endpoints par rate limiting.
- Passwords securely hash honge; plaintext storage prohibited.
- Protected operations server-side authentication aur authorization require karengi.
- Sensitive actions ke liye appropriate re-authentication aur audit trail available hogi.

### B. Multi-Tenancy & Organization Permissions

- Ek user attendee bhi ho sakta hai aur multiple organizations ka member bhi.
- `User.role` ko exclusive single-role identity ki tarha use nahi karenge.
- `OrganizationMember` membership aur organization-specific permissions represent karega.
- Organizer owner team members ko invite/remove kar sakta hai.
- Organization resources par `organizationId` scope enforce hoga.
- Gate staff assignments event-specific hongi.
- Kisi resource ka ID guess karne se unauthorized access nahi milna chahiye.
- Role changes, invitations aur sensitive organization actions audit honge.
- Suspended organizer ke sensitive management operations server-side block honge.

---

## 3. Core Data Entities & Interaction Flow (Data Kahan Se Aata Hai, Kahan Jata Hai)

### A. Core Entities (Database Schema Mental Model)

**1. Identity & Organizations**

1. `User` → (`id`, `email`, `passwordHash`, `emailVerifiedAt`, `status`, `createdAt`)
2. `Organization` → (`id`, `name`, `verifiedStatus`, `paymentAccountRef?`, `createdAt`)
3. `OrganizationMember` → (`id`, `organizationId`, `userId`, `memberRole`, `status`)
4. `EventStaffAssignment` → (`id`, `eventId`, `userId`, `assignedAt`, `status`)

**2. Venues & Events**

5. `Venue` → (`id`, `organizationId`, `name`, `city`, `timezone`, `status`)
6. `VenueSection` → (`id`, `venueId`, `name`, `type`: `RESERVED | GENERAL_ADMISSION`, `capacity`)
7. `VenueSeat` → (`id`, `sectionId`, `row`, `seatNumber`, `coordinates`, `isAccessible`)
8. `SeatMapVersion` → (`id`, `venueId`, `version`, `layoutJson`, `publishedAt`)
9. `Event` → (`id`, `organizationId`, `venueId`, `seatMapVersionId`, `title`, `category`, `description`, `saleStartsAt`, `saleEndsAt`, `eventStartsAt`, `eventEndsAt`, `timezone`, `status`)
10. `TicketTier` → (`id`, `eventId`, `name`, `priceMinor`, `currency`, `colorHex`, `salesLimit?`)
11. `EventSeat` → (`id`, `eventId`, `venueSeatId`, `tierId`, `status`, `activeReservationId?`, `heldUntil?`, `version`)
12. `SeatAllocation` → (`id`, `eventSeatId`, `reservationId`, `status`: `HELD | SOLD | RELEASED`, `closedAt?`, `createdAt`) — current exclusive ownership aur history ke liye.
13. `EventInventory` → (`id`, `eventId`, `sectionId`, `tierId`, `capacity`, `reservedQuantity`, `soldQuantity`, `version`) — GA inventory ke liye.

**3. Reservations & Payments**

14. `Reservation` → (`id`, `userId`, `eventId`, `reservationTokenHash`, `status`, `expiresAt`, `checkoutDeadlineAt?`)
15. `ReservationItem` → (`id`, `reservationId`, `eventSeatId?`, `tierId`, `quantity`)
16. `Order` → (`id`, `userId`, `eventId`, `reservationId`, `subtotalMinor`, `discountMinor`, `feesMinor`, `taxMinor`, `totalMinor`, `currency`, `status`, `idempotencyKey`)
17. `OrderItem` → (`id`, `orderId`, `tierId`, `eventSeatId?`, `unitPriceMinor`, `quantity`)
18. `Payment` → (`id`, `orderId`, `provider`, `providerPaymentId`, `amountMinor`, `currency`, `status`)
19. `Refund` → (`id`, `orderId`, `paymentId`, `amountMinor`, `reason`, `status`)
20. `PromoCode` → (`id`, `eventId`, `code`, `discountType`, `value`, `usageLimit`, `perUserLimit`, `reservedCount`, `redeemedCount`, `expiresAt`, `status`)
21. `PromoRedemption` → (`id`, `promoCodeId`, `orderId`, `userId`, `status`: `RESERVED | REDEEMED | RELEASED`, `reservedUntil?`, `redeemedAt?`)

**4. Tickets & Operational Records**

22. `Ticket` → (`id`, `orderItemId`, `eventId`, `ownerUserId`, `eventSeatId?`, `qrTokenHash`, `status`, `issuedAt`, `checkedInAt?`)
23. `TicketTransfer` → (`id`, `ticketId`, `fromUserId`, `toUserId`, `status`, `expiresAt`)
24. `CheckIn` → (`id`, `ticketId`, `eventId`, `staffUserId`, `gateId?`, `checkedInAt`)
25. `WebhookEvent` → (`id`, `provider`, `providerEventId`, `status`, `processedAt`)
26. `AuditLog` → (`id`, `actorUserId`, `organizationId?`, `action`, `resourceId`, `timestamp`)
27. `OutboxEvent` → (`id`, `eventType`, `payload`, `status`, `createdAt`) — reliable asynchronous processing ke liye.

### B. Important Entity Rules

**Database Authority**

- PostgreSQL authoritative source of truth hoga.
- Redis caching, rate limiting, pub/sub aur real-time fanout ke liye use hoga.
- Redis lock akela ticket ownership guarantee nahi karega.
- Redis failure, restart ya delayed message double-selling allow nahi karega.
- Financial values smallest currency units mein store honge; floating-point calculations use nahi hongi.
- Order creation par unit price, tax, fees aur discount ka immutable snapshot store hoga.

**Seat Exclusivity & Allocation Constraints**

- `EventSeat` mein current seat state, active reservation reference, hold expiry aur version maintain hoga.
- `SeatAllocation` exclusive current ownership aur historical allocation records maintain karega.
- Database mein ek `eventSeatId` ke liye maximum one open allocation allowed hogi.
- `SeatAllocation` par partial unique index hoga jo `eventSeatId` ke liye uniqueness enforce kare jab `closedAt IS NULL`.
- `HELD → SOLD` transition same allocation ko preserve karega; ownership prematurely release nahi hogi.
- Expiration, cancellation ya policy-approved resale par previous allocation atomically close hogi.
- `ReservationItem` ko historical booking records ke liye retain kiya jayega, current ownership authority ke liye nahi.
- `EventSeat` update, allocation creation/closure aur reservation state transition same PostgreSQL transaction mein honge.
- Existing expired allocation ko reclaim karte waqt transaction old claim close karegi aur new claim create karegi.
- Expiration directly dynamic `NOW()`-based unique index se enforce nahi hogi.
- Sold seat ke liye confirmed ticket allocation aur inventory constraints duplicate active ownership prevent karenge.
- Database foreign keys, unique constraints aur consistency checks mandatory hongi.

**Inventory & Ticket Rules**

- `Event` + `VenueSeat` combination unique hoga.
- GA reservations atomic capacity counters aur reservation records se manage hongi.
- `reservedQuantity + soldQuantity` capacity exceed nahi kar sakte.
- Expired GA reservations on-demand reconciliation ya worker cleanup se safely release hongi.
- Ek order mein multiple order items aur tickets ho sakte hain.
- Ticket aur order separate lifecycle entities hongi.
- Published seat maps versioned rahenge.
- Sold/held seats ko unsafe editing, deletion ya remapping se protect karenge.

**Promo Code Rules**

- Promo usage limit `reservedCount + redeemedCount` ke against enforce hogi.
- Available quota ka check aur counter update same database transaction mein hoga.
- Each checkout-specific allocation ka corresponding `PromoRedemption` record hoga.
- Failed/expired checkout unused promo quota release karega.
- Successfully paid order promo ko permanently redeem karega.
- Duplicate payment/webhook event duplicate promo redemption create nahi karega.
- Per-user limits concurrency-safe enforce honge.
- Refunded order ka promo quota automatically restore nahi hoga unless explicit business policy allow kare.

**Payment Provider Rules**

- Payment provider selection target market aur legal eligibility ke according hoga.
- Stripe ko universally available assume nahi karenge.
- Provider-specific integration abstracted hogi.
- Payment, reservation aur order state consistency external payment failures ke bawajood maintain hogi.

### C. End-to-End Data Flow (8 Critical Journeys)

**1. Setup Flow (Organizer → Venue → Event → DB)**

- Organizer organization create karta hai aur verification/approval complete karta hai.
- Venue create karta hai aur stands/sections define karta hai.
- Reserved sections mein rows, seat numbering, positions aur accessibility labels configure karta hai.
- GA sections mein capacity define karta hai.
- Event create karta hai, ticket tiers, pricing, promo codes, sale window, currency aur event schedule set karta hai.
- System venue snapshot/version ke according event-specific inventory generate karta hai.
- Organizer event preview karta hai aur validation pass hone par publish karta hai.
- Sale scheduled time par automatically start hoti hai.
- Published event changes restricted aur audit-logged hongi.
- Pricing, capacity ya seat-map modifications existing confirmed sales invalidate nahi kar sakengi.

**2. Live Seat Selection & Reservation Flow (Attendee → API → PostgreSQL → Redis → Realtime)**

- Attendee event open karta hai.
- System initial authoritative seat-map snapshot, inventory counts, pricing, inventory version aur server time return karta hai.
- User available seats ya GA ticket quantity select karta hai (maximum 6).
- Backend verify karta hai: sale active hai, user authenticated hai, selection valid hai aur rate limits pass karti hai.
- PostgreSQL transaction requested seats ki current ownership lock/check karti hai.
- Har reserved seat ke liye active allocation absent ya safely reclaimable honi chahiye.
- Transaction mein `SeatAllocation` create hoti hai aur `EventSeat.activeReservationId`, `heldUntil`, `status` aur `version` update hote hain.
- Partial unique index same seat ke conflicting open allocations reject karega.
- Agar 6 seats request ki hain aur ek bhi unavailable hai, complete transaction rollback hogi.
- GA selection ke liye capacity atomic update se reserve hogi.
- Successful reservation ko unique token aur server-side `expiresAt` milega.
- Default hold duration **10 minutes** hogi.
- Database commit ke baad `OutboxEvent` create/publish pipeline availability updates distribute karegi.
- Redis pub/sub aur active SSE/WebSocket connections ke through other browsers update honge.
- Other attendees ko `SEAT_HELD` ya inventory count change show hoga.
- Countdown client mein visible hoga, lekin authority server time hogi.
- Hold expire hone par inventory reclaimable hogi, chahe background cleanup delayed ho.
- Reclaim transaction mein old ownership close, corresponding counters update aur new ownership atomically establish hogi.
- User reservation cancel kare to inventory safely release ho.
- Repeated holds, hoarding aur excessive active reservations rate-limited hongi.
- Disconnected clients reconnect par authoritative snapshot/version fetch karenge.

**3. Checkout & Race-Free Payment Flow (Reservation → Order → Promo Allocation → Payment → Webhook)**

- Checkout se pehle server verify karta hai ke reservation valid hai, user hi owner hai aur payment initiate karna allowed hai.
- Promo code input par backend eligibility aur estimated discount validate karta hai.
- Promo preview quota permanently claim nahi karega.
- Checkout initiation par promo quota atomically reserve hogi.
- Transaction mein `PromoCode.reservedCount` increment aur `PromoRedemption(RESERVED)` create hoga.
- Quota claim sirf tab successful hogi jab `reservedCount + redeemedCount < usageLimit`.
- Per-user limit bhi transaction-safe manner mein validate hogi.
- Agar promo quota unavailable ho, checkout user ko clear rejection dega aur revised total confirm karna hoga.
- Backend subtotal, discount, fees, taxes aur final amount calculate karega. Client-provided prices trusted nahi hongi.
- Order immutable price snapshot aur idempotency key ke saath create hoga.
- Reservation ko controlled `CHECKOUT_PENDING` state mein move kiya ja sakta hai, with finite finalization deadline.
- Promo quota reservation checkout finalization deadline ke saath align hogi.
- Payment provider ke through secure checkout initiate hoga.
- Provider response/webhook verify hogi: signature, payment ID, amount, currency aur order mapping.
- Webhook duplicates aur out-of-order events safely handle honge.
- Successful and eligible payment par transactional fulfillment hoga:
  - `SeatAllocation` `HELD → SOLD` transition karegi.
  - `EventSeat` `SOLD` mark hogi aur active hold fields clear honge.
  - GA reserved inventory sold inventory mein move hogi.
  - Order `PAID` hoga.
  - Har purchased ticket ke liye unique QR credential create hoga.
  - `PromoRedemption` `REDEEMED` mark hogi.
  - `reservedCount` decrement aur `redeemedCount` increment atomically honge.
  - Ticket/notification events background processing ke liye outbox mein persist honge.
- Same payment ka webhook multiple times aaye tab bhi duplicate tickets ya promo redemption generate nahi hogi.
- Failed/canceled checkout reservation aur promo quota ko safe release rules ke according release karega.
- Checkout expire hone par `PromoRedemption` `RELEASED` hogi aur `reservedCount` safely decrement hoga.
- Payment late succeed ho aur inventory validly assigned nahi ho sakti to ticket issue nahi hoga; reconciliation aur provider-supported refund/recovery flow trigger hoga.
- Gateway outage, webhook failure aur worker restart ke liye retry/reconciliation available hogi.
- User ko `SUCCESS`, `PENDING`, `FAILED` ya `EXPIRED` ke accurate states show honge.
- Browser redirect alone payment confirmation nahi hoga.

**4. Ticket Issuance & Management Flow (Order → Tickets → User Wallet)**

- Confirmed payment ke baad tickets issue hongi.
- Har ticket ka unique, unpredictable QR credential hoga.
- Raw QR token securely deliver hoga; database mein verification ke liye hash store hoga.
- User **My Tickets** section mein purchased tickets dekh sakega.
- Ticket detail mein event, venue, date/time, section, row, seat/tier aur QR show hoga.
- User ticket download kar sakega.
- Order receipt aur purchase confirmation email send hogi.
- Email delivery fail hone se successful purchase reverse nahi hogi.
- Transfer eligible ho to user registered recipient ko ticket transfer initiate kar sakega.
- Accepted transfer ke baad ownership atomically update hogi aur previous QR invalidate/rotate hoga.
- Checked-in, canceled, refunded ya restricted ticket transfer nahi ho sakti.
- Same ticket ke concurrent transfer/check-in operations race-safe honge.

**5. Gate Check-In Flow (Gate Staff → Scanner → API)**

- Gate staff login karta hai aur assigned event select karta hai.
- Camera-based QR scanner open hota hai.
- QR scan backend API par secure verification ke liye send hota hai.
- Backend validate karta hai:
  - Staff assigned event ke liye authorized hai.
  - Ticket authentic aur matching event ka hai.
  - Ticket active, paid aur valid hai.
  - Ticket canceled/refunded/revoked nahi hai.
  - Ticket already checked-in nahi hai.
  - Entry allowed event window ke andar ho rahi hai.
- Atomic database transaction check-in record create karti hai aur ticket mark karti hai.
- Same ticket simultaneously 2 gates par scan ho to sirf ek check-in successful hoga.
- Scanner clear feedback show karega:
  - **Green:** `VALID ENTRY`
  - **Red:** `ALREADY SCANNED`
  - **Red:** `INVALID / CANCELED / WRONG EVENT`
  - **Amber:** `NETWORK ERROR — NOT VERIFIED`
- Network failure ko successful entry assume nahi karenge.
- Camera permission unavailable ho to manual ticket-code input fallback hoga.
- MVP mein scanner online-only hoga; offline check-in supported nahi hogi.
- Live entry count updated rahega.

**6. Refund, Cancellation & Postponement Flow**

- Organizer applicable refund policy ke mutabiq refund initiate kar sakta hai.
- Attendee eligible order/ticket ke liye refund request kar sakta hai.
- Refund amount server calculate karega aur provider ke through process hoga.
- Refund pending, succeeded aur failed states record honge.
- Refund finalization par affected tickets revoke/invalid hongi.
- Ticket already check-in ho chuka ho to refund eligibility special policy ke under validate hogi.
- Refunded reserved seat automatically resale par available nahi hogi; event resale policy explicitly decide karegi.
- Agar resale allowed ho, old `SeatAllocation` atomically close hogi aur seat `AVAILABLE` banegi.
- Event cancel hone par affected buyers identify honge aur configured cancellation/refund workflow trigger hoga.
- Postponed event ke liye new date/time communicate hogi aur ticket validity/refund eligibility policy ke according manage hogi.
- Refund failures reconciliation queue mein visible honge.
- Har sensitive refund/cancellation action audit-logged hoga.
- Promo usage refund hone par automatically reusable nahi hogi unless promo policy explicitly specify kare.

**7. Notifications & Operational Updates Flow**

- Signup/email verification emails.
- Purchase confirmation and receipt.
- Ticket issue/transfer notifications.
- Event cancellation/postponement notifications.
- Refund status notifications.
- Organizer ko important event/sales operational alerts.
- Notifications background workers ke through retryable hongi.
- Failed notification successful payment/ticket issuance ko invalidate nahi karegi.

**8. Organizer Analytics & Gate Monitoring Flow**

- Organizer event-specific dashboard dekhega:
  - Total tickets sold.
  - Available / held / sold inventory.
  - Gross sales, refunds, fees aur net sales summary.
  - Sales by tier/section.
  - Promo usage: Reserved, Redeemed, Remaining.
  - Live check-in and attendance count.
- Metrics sirf apni organization ke authorized events ke liye accessible hongi.
- Payment pending aur refunded amounts ko confirmed revenue ke saath incorrectly mix nahi kiya jayega.
- Super Admin platform-wide aggregated analytics aur permitted dispute records dekh sakega.

### D. Business State Machines

**Event Status:**

`DRAFT → PUBLISHED → ON_SALE → SALES_CLOSED → COMPLETED`

Additional controlled states: `SALES_PAUSED`, `POSTPONED`, `CANCELED`.

**Seat Allocation Status:**

`HELD → SOLD`

Alternative transition: `HELD → RELEASED`.

Policy-approved resale/revocation ke case mein sold allocation close ho sakti hai; historical record retained rahega.

**Reservation Status:**

`ACTIVE → CHECKOUT_PENDING → CONFIRMED`

Alternative terminal states: `EXPIRED`, `RELEASED`, `CANCELED`.

**Order Status:**

`PENDING_PAYMENT → PAID → PARTIALLY_REFUNDED / REFUNDED`

Alternative states: `PAYMENT_FAILED`, `CANCELED`, `REQUIRES_REVIEW`.

**Promo Redemption Status:**

`RESERVED → REDEEMED`

Alternative: `RESERVED → RELEASED`.

**Ticket Status:**

`ACTIVE`, `TRANSFER_PENDING`, `REVOKED`, `CANCELED`, `REFUNDED`.

Check-in separate record/timestamp se track hogi, taake ticket validity aur entry history independently auditable ho.

**Important:** State transitions backend-controlled, validated, idempotent aur audited hongi. Invalid transition API se force nahi ki ja sakti. State machines ke allowed transitions aur failure recovery rules implementation se pehle formally define honge.

---

## 4. Design System & UI Direction (Pehle Se Defined)

EventSeat ek premium, minimal, dark-first interface follow karega. Visual style **Dark Mode + Restrained Glassmorphism + Neutral Palette + Subtle Emerald/Amber Accents + Tailwind CSS + Motion** hogi.

Implementation se pehle `design-tokens.json` aur anchor screens define hongi, taake agent inconsistent UI patterns generate na kare.

### A. Design Tokens (`design-tokens.json`)

**Backgrounds:**
- Canvas: `#09090B`
- Elevated Card: `#121216`
- Glass Overlays/Drawers: `rgba(24, 24, 29, 0.72)` with `backdrop-blur-md`
- Border: `rgba(255, 255, 255, 0.08)` (1px hairline)

**Seat Status Semantics:**
- Available: `#27272A` (Hover: `#3F3F46`)
- Selected by You: `#10B981` (Emerald)
- Held by Others: `#F59E0B` (Muted Amber)
- Sold: `#18181B` (Low opacity, disabled)
- Blocked/Unavailable: Distinct disabled style/pattern

**Design Rules:**
- No unnecessary gradients or over-animated UI.
- Clear information hierarchy and typography.
- Glass effects limited to selected overlays/drawers.
- Consistent components, spacing and interactive states.
- All controls keyboard-accessible where practical.
- Seat statuses distinguishable without relying only on color.
- Loading, empty, error, expired, sold-out aur disconnected states designed.
- Responsive layouts desktop, tablet aur mobile ke liye.
- Realtime reconnect hone par stale availability visibly refresh hogi.
- Invalid/expired promo codes aur quota-exhausted promo states ke liye clear feedback.

### B. 6 Anchor Screens (Jinhe Dekh Kar Agent Poori App Banayega)

**1. Event Discovery & Details Screen**

- Event search, filters (city, category, date) aur event cards.
- Featured events.
- Event details: title, description, venue, event date/time, ticket pricing range.
- Sale status: `COMING SOON`, `ON SALE`, `SOLD OUT`, `CANCELED`.
- CTA: `Select Tickets`.

**2. Live Stadium Seat-Map & Reservation Screen**

- Desktop par approximately left 70% interactive SVG/Canvas seat map.
- Right 30% sticky glass reservation/checkout summary.
- Pan/zoom, section navigation, tier filters aur seat legend.
- Reserved seating aur GA selection modes.
- Selected seat details, pricing breakdown aur maximum 6 tickets.
- Live `09:59` countdown, server-synchronized.
- Held/sold seats non-selectable.
- Reservation expiry aur allocation-conflict feedback.
- Mobile par responsive seat map + bottom-attached checkout summary.
- Large seat maps performant render hon, without freezing browser.
- Network disconnect/reconnect status.
- Snapshot resynchronization ke baad updated availability reflect ho.

**3. Checkout & Payment Screen**

- Selected tickets summary.
- Detailed subtotal, discount, fees, tax and total.
- Promo code input and validation feedback.
- Promo status: `VALID`, `INVALID`, `EXPIRED`, `LIMIT REACHED`, `RESERVED`.
- Secure payment initiation.
- `Processing`, `Pending`, `Success`, `Failed`, `Expired` states.
- Double-submit prevention.
- Payment success confirmation ke baad ticket navigation.

**4. My Tickets & Ticket Details Screen**

- Upcoming aur past events.
- Order history and payment receipts.
- Individual ticket cards with QR.
- Ticket download.
- Transfer workflow.
- Refund eligibility/status.
- Canceled/refunded/used tickets par clear visual labels.

**5. Organizer Event & Seat-Builder Dashboard**

- KPI cards: Revenue, Tickets Sold, Capacity %, Active Reservations, Check-ins.
- Event list and creation wizard.
- Venue/section/row generator.
- Visual seat map editor with selection and tier assignment.
- GA capacity configuration.
- Pricing/promo management.
- Promo usage quota and redemption analytics.
- Publishing validation checklist.
- Gate staff assignment.
- Sales reporting and refund operations.
- Published event editing restrictions.

**6. Mobile Gate Scanner View**

- Mobile-first, high-contrast camera QR frame.
- Large `VALID ENTRY` / `ALREADY SCANNED` / `INVALID` feedback.
- Distinct network failure indication.
- Event name and current gate context.
- Instant entry count.
- Manual code fallback.
- Fast repeated scanning without duplicate submission.
- Minimal UI distraction for fast event-day operations.

### C. Additional Operational Screens

6 anchor screens ki design language reuse karke following functionality bhi implement hogi:

- Login / Signup / Password Recovery.
- Account Profile.
- Organization Settings & Team Management.
- Promo Code Management.
- Refund and Order Management.
- Super Admin Organizer Approval & Platform Dashboard.
- Event Staff Assignment.
- Access Denied / Not Found / Maintenance / Network Error pages.

---

## 5. Security, Reliability & High-Concurrency Requirements

### A. Reservation Correctness & Seat Exclusivity

- PostgreSQL transactions, row-level locks, conditional writes aur constraints inventory correctness enforce karenge.
- Redis failure, worker delay ya realtime message loss double-selling cause nahi kar sakte.
- Reserved seat ke liye maximum one open `SeatAllocation` database-enforced hogi.
- Partial unique index `eventSeatId` par apply hoga, where `closedAt IS NULL`.
- `EventSeat.activeReservationId`, `heldUntil`, `status` aur `version` current reservation state track karenge.
- Current open allocation aur `EventSeat` state mein mismatch transaction/reconciliation checks se detect aur prevent hoga.
- Expired ownership reclamation atomic database transaction ke through hogi.
- Dynamic time-based conditions unique index ke predicate mein use nahi hongi.
- Payment fulfillment existing allocation ko `HELD → SOLD` move karega; second competing allocation create nahi karega.
- GA inventory mein reserved + sold quantity capacity exceed nahi karegi.
- Multi-seat requests all-or-nothing hongi.
- Reservation expiration server-side authoritative hogi.
- Concurrent requests predictable conflict responses return karengi.
- Deadlocks, transaction retries aur database lock contention explicitly handle honge.
- Database constraints aur transaction behavior automated integration tests mein verify honge.

### B. Payment & Promo Code Security

**Payment:**
- Payment credentials application mein directly store nahi hongi.
- Supported hosted/tokenized payment flow use hoga.
- Webhook signature verification mandatory.
- Webhook processing idempotent hoga.
- Amount/currency/order ownership validation mandatory.
- Late payments, duplicate webhooks aur failed fulfillment recoverable honge.
- Refund and reconciliation jobs durable hongi.
- Organizer payouts/commission handling actual provider capability aur legal market constraints ke mutabiq implement hogi.

**Promo Code Concurrency:**
- Promo code `usageLimit` database-enforced transactional counters se manage hoga.
- Atomic conditional update sirf available quota ke liye `reservedCount` increment karega.
- `PromoRedemption` record aur quota counter same transaction mein persist honge.
- `reservedCount + redeemedCount <= usageLimit` invariant maintain hoga.
- Checkout success par reserved quota redeemed quota mein convert hogi.
- Checkout expiration/failure par unused reserved quota release hogi.
- Duplicate apply/checkout requests same promo quota multiple times consume nahi karengi.
- One promo per order policy apply hogi.
- Per-user usage limits concurrent requests mein enforce honge.
- Background cleanup delayed hone par expired promo reservations safely reclaim ki ja sakengi.
- Payment success aur promo finalization inconsistencies reconciliation se recover hongi.

### C. Authorization & Abuse Prevention

- Backend-enforced RBAC and organization isolation.
- Every event, order, ticket and scanner endpoint ownership/assignment validate karega.
- Seat-hold rate limiting per user/IP.
- Maximum 6 tickets per reservation.
- Maximum active holds per account configurable.
- Suspicious repetitive hold behavior throttled/logged hoga.
- Promo brute-force aur repeated discount attempts rate-limited hongi.
- Sensitive endpoints par CSRF protection where applicable, secure cookies, input validation aur injection prevention.
- Sensitive data logs mein expose nahi hoga.
- Personal data collection minimum necessary hogi.
- Audit trail for refunds, role changes, pricing edits aur admin actions.

### D. Real-Time Fanout & Deployment Reliability

**Architecture Decision:**

EventSeat ke real-time updates transport aur deployment target compatible honge. Backend booking correctness realtime infrastructure se independent rahegi.

**Preferred MVP Architecture:**

- Next.js frontend.
- Dedicated TypeScript API/backend service.
- PostgreSQL authoritative booking database.
- Redis caching, pub/sub, rate limiting aur fanout.
- Dedicated background workers for reliable jobs.
- SSE for server-to-browser seat/inventory updates where bidirectional communication unnecessary hai.

**Alternative Deployments:**

- Vercel Functions native WebSocket support ke saath deploy karna supported option hai.
- WebSocket/SSE selection expected concurrent connections, hosting limits, operational cost aur load testing ke according finalize hogi.
- Managed WebSocket providers (Ably/Pusher etc.) alternative rahenge.
- Transport implementation dependency isolated hogi, taake core booking logic change na karni pade.

**Real-Time Consistency Rules:**

- Event/section-scoped channels.
- Initial authoritative inventory snapshot.
- Versioned inventory updates and monotonically increasing revisions.
- Browser reconnect par fresh snapshot/version resynchronization.
- Redis Pub/Sub delivery ko guaranteed delivery nahi samjhenge.
- Committed database changes transactional outbox mein persist honge.
- Reliable worker event publish karega aur failed delivery retry karega.
- Clients missed/out-of-order updates detect karke snapshot refresh karenge.
- Real-time fanout failure seat reservation correctness affect nahi karegi.
- Browser UI stale seat select kar le to backend authoritative conflict response return karega.
- Connection count, fanout lag, event delivery failures aur reconnect rates monitor honge.
- Large live events ke liye update batching/coalescing aur connection load testing required hogi.

### E. System Operations

- Structured application logging.
- Audit logs for refunds, permissions, event edits and administrative operations.
- Worker retry and dead-letter handling.
- Expired reservation and promo quota cleanup.
- Payment reconciliation.
- Seat allocation/inventory consistency reconciliation.
- Health checks and monitoring.
- Database migration and backup/restore procedure.
- Graceful handling of database, Redis, provider and notification outages.
- Graceful shutdown aur safe worker restart handling.
- Deployment-specific connection, timeout aur scaling limits verification.

---

## 6. Acceptance Criteria (Development Complete Kab Samjha Jayega?)

**1. Organization Isolation**

Organizer A kisi bhi method se Organizer B ka private event management data, orders, attendee details ya sales reports access nahi kar sakta.

**2. Concurrent Reservation Test**

Same seat ke liye 1,000 concurrent reservation attempts execute kiye jayein; exactly one successful active reservation ho aur koi oversell na ho.

**3. Multi-Seat Atomicity**

6-seat reservation mein ek unavailable ho to entire reservation fail ho. Database mein partial holds na bachain.

**4. Reservation Expiry**

10-minute reservation expire hone ke baad buyer checkout complete na kar sake unless valid controlled payment-finalization state already established ho.

**5. Duplicate Payment Webhook**

Same successful webhook multiple times process hone par only one fulfillment aur expected number of tickets generate hon.

**6. Late Payment Recovery**

Payment reservation expiry ke baad confirm hone par system ticket double-issue na kare; safe reconciliation/refund action record ho.

**7. General Admission Capacity**

High concurrency mein GA ticket sale section capacity exceed na kare.

**8. QR Duplicate Scan**

Same QR simultaneously two gates par scan ho to exactly one successful check-in ho; other request reject ho.

**9. Ticket Transfer Integrity**

Ticket transfer accept hone ke baad original QR invalid ho, new owner authorized ho, aur old owner ticket use na kar sake.

**10. Refund & Cancellation**

Refunded/canceled ticket gate scanner par invalid ho. Refund records aur payment status consistent rahen.

**11. Real-Time Reconnection**

Disconnected browser reconnect hone par correct authoritative availability fetch kare; stale local seat state par booking allow na ho.

**12. Accessibility & Responsive UI**

Seat selection desktop/mobile par functional ho, keyboard navigation aur status labels available hon, aur critical actions color-only signals par depend na karein.

**13. End-to-End Purchase Journey**

Organizer publishes event → attendee reserves inventory → applies promo → pays → receives ticket → gate staff scans → check-in succeeds. Complete workflow automated test se verify ho.

**14. Failure Recovery**

Redis outage, worker restart, webhook retry aur notification failure ke scenarios mein orders/inventory incorrectly mutate na hon, aur recovery documented/tested ho.

**15. Verification Before Release**

Unit tests, integration tests, concurrency/load tests, end-to-end tests, lint, build, security review aur deployment smoke tests pass hon. Actual latency, throughput aur availability targets implementation planning mein separately define aur measure kiye jayen.

**16. Database-Enforced Seat Ownership Consistency**

- Same event seat par multiple concurrent reservation attempts test hon.
- Expiration worker, new reservation request aur payment webhook simultaneously execute hon.
- Database partial unique index conflicting open allocations prevent kare.
- `EventSeat` aur `SeatAllocation` current state consistent rahe.
- Expired allocation safely close hokar new valid allocation establish ho.
- Sold allocation without authorized release reuse nahi ho.
- Transaction rollback/crash ke baad orphaned active ownership ya duplicate ticket allocation na ho.

**17. Atomic Promo Code Quota Concurrency**

- Promo `usageLimit = 100` configure ho.
- 500 concurrent checkout promo allocations initiate hon.
- Maximum 100 successful quota reservations hon.
- `reservedCount + redeemedCount` kabhi 100 exceed na kare.
- Failed/expired checkouts quota release karein.
- Successful payments exactly once quota redeem karein.
- Duplicate webhooks quota double-increment na karein.
- Same user concurrent orders se `perUserLimit` bypass na kar sake.
- Worker delay/restart ke baad expired promo quotas recover hon.
- Final redemption records aur counters consistent rahen.

---

## 7. MVP Scope Boundaries (Kya Abhi Nahi Banana)

EventSeat V3 ka focus complete functional ticket booking experience aur verified reservation correctness hoga.

Following features initial release ka required scope nahi hongi:

- Native iOS/Android apps (responsive web/PWA sufficient).
- Offline gate synchronization.
- AI-based dynamic ticket pricing.
- AI-generated venue layouts.
- Ticket resale marketplace or bidding.
- Complex seat recommendation engine.
- Social networking or event community features.
- Multi-provider payment routing from day one.
- Advanced enterprise custom roles and white-label domains.
- Microservices decomposition without demonstrated need.
- Complex distributed locking infrastructure where PostgreSQL transactions are sufficient.
- Fully custom WebSocket infrastructure when SSE or a managed solution fulfills actual requirements.

**Initial Release Goal:**

Ek organizer event successfully publish kar sake, multiple attendees simultaneously tickets safely purchase kar saken, aur gate staff verified QR check-ins perform kar sake — with correct payments, ownership, promos, refunds, authorization and failure recovery.

**Architecture Principle:**

PostgreSQL inventory aur financial state ka authoritative source hoga. Redis performance/fanout support karega, not correctness. Seat allocations aur promo quotas database transactions/constraints se protect hongi. External payment lifecycle idempotent aur recoverable hoga. Realtime transport hosting environment ke according select hoga.

**Development Principle:**

Start with a modular, testable architecture. Product functionality, security, race-free inventory correctness aur operational reliability ko visual polish ya unnecessary system complexity par priority di jayegi.

Har implementation phase mein requirements → plan → implementation → tests → verification → review follow hoga.

**Release Standard:**

EventSeat V3 tab complete consider hoga jab all 17 acceptance criteria verified hon, payment provider integration target market ke liye supported ho, aur actual deployment environment mein concurrency, recovery aur security tests pass hon.