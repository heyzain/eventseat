# AGENTS.md — EventSeat V2 Senior Engineering Contract

## 0. Source of Truth Files
Before writing or modifying any code, always read and obey:
1. `docs/SPEC.md` — Complete EventSeat V2 Functional, RBAC, State Machine, and Acceptance Criteria specification.
2. `design-tokens.json` — Exact visual tokens, Obsidian Forest palette (`#060B08` canvas, `#C5F59B` primary accent, `#F3F5F0` QR pass), layout shells, and 6 anchor screen structures.

## 1. Mandatory Execution Protocol (No Vibe Coding)
- **Plan Before Code:** Never write implementation code directly. First output a concise Technical Plan covering: affected files, DB schema/migration impact, state machine transitions, and edge cases.
- **TDD for Critical Paths:** For reservation locking, GA capacity decrement, payment webhooks, promo redemptions, ticket transfers, and QR gate check-ins, write failing integration/concurrency tests BEFORE implementing the service logic.
- **Strict Layering:**
  `UI Components (Client)` -> `Custom Hooks / TanStack Query` -> `Next.js Route Handlers / Server Actions` -> `Domain Services` -> `Repositories (Drizzle/Prisma + PostgreSQL)`.
  Never put raw database queries, pricing math, or state transitions inside UI components or API route handlers.

## 2. Frontend & React Discipline (`vercel-react-best-practices`)
- **Re-render Control (Crucial for 500+ Seat Map):**
  - Normalize seat map state by `seatId` (`Record<string, SeatState>`). Never pass the entire seats array to individual seat nodes.
  - Wrap individual `SeatNode` components in `React.memo` and pass ONLY primitive props (`id`, `x`, `y`, `status`, `tierColor`, `isSelected`).
  - Use stable `useCallback` handlers keyed by `seatId` (e.g., `onToggleSeat(seatId)`) rather than inline arrow functions inside `.map()`.
  - Derive computed values (subtotal, selected count, tier filters) during render — NEVER sync derived state using `useEffect`.
- **Zero Network Race Conditions:**
  - Raw `useEffect` + `fetch` is STRICTLY BANNED for server state.
  - Use TanStack Query with deterministic query keys (`['events', filters]`, `['seat-map', eventId]`) so rapid filter clicks or event switches automatically cancel or ignore stale out-of-order responses.
  - For imperative searches/mutations, use `AbortController` or monotonic request sequence IDs.
  - Disable submit buttons immediately on click and pass client-generated `idempotencyKey` headers on reservation and payment endpoints.
- **Visual & Accessibility Fidelity:**
  - Strictly use tokens from `design-tokens.json`. Never invent arbitrary purple/blue gradients or light-mode backgrounds (except `#F3F5F0` for the physical QR ticket card).
  - Seat statuses (`AVAILABLE`, `HELD`, `SOLD`, `BLOCKED`) must be distinguishable via shape/pattern/ARIA labels, not color alone.
  - Every data view must implement Loading (skeleton), Empty, Error, Expired Hold, and Reconnecting states.

## 3. Backend, Concurrency & Security Rules (`trailofbits` Standards)
- **Database is the Sole Authority:**
  - PostgreSQL transactions and constraints enforce seat and GA inventory correctness. Redis is strictly for caching, rate limiting, and Pub/Sub real-time fanout — never rely on Redis locks alone for ownership.
  - All money fields MUST use integer minor units (`priceMinor`, `totalMinor`) — floating-point currency math is forbidden.
  - Multi-seat reservations (max 6) are atomic all-or-nothing transactions.
- **Idempotency & Webhooks:**
  - Verify payment webhook cryptographic signatures before parsing payloads.
  - Deduplicate webhooks via unique `(provider, providerEventId)` in `WebhookEvent`.
  - Never issue tickets from a frontend redirect URL; only confirmed server-side payment fulfillment transitions `Order -> PAID` and `EventSeat -> SOLD`.
- **Strict Multi-Tenant RBAC (Zero IDOR):**
  - Never trust client-supplied `userId`, `organizationId`, or ticket prices.
  - Every Organizer query/mutation MUST verify active `OrganizationMember` permissions for that `organizationId`.
  - Every Gate Scanner request MUST verify active `EventStaffAssignment` for that specific `eventId` and perform an atomic `WHERE checkedInAt IS NULL` update.
  - Log all role changes, refunds, event edits, and admin actions to `AuditLog`.