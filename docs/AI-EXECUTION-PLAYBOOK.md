# EventSeat V3 — AI Engineering Execution Playbook

**Version:** 1.0  
**Project:** EventSeat  
**Product source of truth:** `docs/SPEC.md` (EventSeat V3; 17 Acceptance Criteria)  
**Audience:** Product owner, Claude Code, Codex, independent AI reviewers  
**Status:** Proposed execution policy; architecture/hosting/payment decisions require Step 0 approval.

> **Purpose:** Yeh document batata hai ke EventSeat ko zero se release candidate tak **kis sequence mein** build karna hai, **agent ko exact kya prompt dena hai**, **har stage se kya expect karna hai**, **quality gate kya hoga**, aur **Git commit kab karna hai**. Isay `docs/AI-EXECUTION-PLAYBOOK.md` ke naam se repo mein rakho. Yeh `SPEC.md` ko replace nahi karta.

---

## 1. Starting Point — Existing Baseline

Available workspace screenshot / conversation ke mutabiq files:

```text
eventseat/
├── .agents/skills/
│   ├── vercel-composition-patterns/
│   ├── vercel-react-best-practices/
│   └── web-design-guidelines/
├── design/screens/
│   ├── 01-discover.png
│   ├── 02-seat-selection.png
│   ├── 03-checkout.png
│   └── 04-my-tickets.png
├── docs/SPEC.md
├── AGENTS.md
├── CLAUDE.md
├── design-tokens.json
└── skills-lock.json
```

**Installed tools reported by project owner:** Superpowers, Trail of Bits `insecure-defaults`, `differential-review`, `sharp-edges`. **Actual activation, file contents, baseline commit and `SPEC.md` version must be verified by the agent**; do not assume screenshot proves successful execution. **Reference screens 05-organizer and 06-gate-scanner were not shown**; record their absence, do not invent approved mockups.

**Baseline rule:** Existing clean baseline commit ko preserve karo. No history rewrite, force push, direct production changes or unapproved project-wide rewrite.

### Files to add after Step 0

```text
docs/
├── SPEC.md                       # V3: business requirements, immutable unless approved
├── AI-EXECUTION-PLAYBOOK.md     # this operating policy
├── ARCHITECTURE.md              # components, ownership, data flow, ERD, invariants
├── DECISIONS.md                 # ADRs: approved, provisional, unresolved
├── IMPLEMENTATION-PLAN.md      # ordered atomic tasks with file paths and checks
├── ACCEPTANCE-MATRIX.md        # AC-01..AC-17 linked to automated evidence
├── PROGRESS.md                  # stage status, test evidence, commit hashes, blockers
└── RELEASE-VERIFICATION.md      # Step 7 actual results and operational risks
```

Create only relevant files in appropriate stages; don't create empty files to make the tree look complete.

---

## 2. Non-Negotiable Engineering Rules

1. **`docs/SPEC.md` is the product contract.** Do not silently change functionality or remove acceptance criteria. Product scope changes need owner approval and documented decision.
2. **PostgreSQL owns correctness:** seat exclusivity, GA capacity, holds, orders, promo quota, ticket identity and check-in must be transaction/constraint safe. Redis is not the ultimate booking authority.
3. **Payments are external:** no assumption of a single atomic DB+gateway transaction. Verify signed webhooks, use durable idempotency/reconciliation, and never issue tickets on a browser redirect alone.
4. **One code-writing lead per task.** Codex or Claude Code may implement; a separate reviewer (fresh context/subagent or other tool) checks spec compliance and security-sensitive changes. Avoid simultaneous editing of the same files.
5. **Test-driven where viable:** failing test first, minimal implementation, passing test, refactor, relevant review, fresh verification. UI tasks may start from approved visual references but still require behavior/accessibility tests.
6. **Never claim something passed without actually running it.** Report exact command, execution environment, outcome, and coverage. “Not run” is not “passed.”
7. **Use skills selectively:** Superpowers for planning/execution/verification; Vercel React and composition for UI; web design guidelines for accessibility; Trail of Bits for security-focused reviews. Skill output is a finding to validate, not proof of safety.
8. **No uncontrolled scope creep:** avoid adding features outside V3, premature microservices or broad dependency churn. Any new package needs a clear reason and compatibility/security check.
9. **No secrets in Git:** `.env` and credentials never committed; `.env.example` contains placeholders. No real charge, email blast, irreversible external action, production deployment, database wipe or force command without explicit authorization.
10. **Commit only verified, reviewable units.** A task is not complete just because code compiles. Progress records must match actual tests/commits.
11. **No automatic `git push`/merge/release.** Local, scoped commits can be made after verified tasks within an approved stage. Pushing, merging and deploying need explicit owner instruction.
12. **No design guessing:** the four shown PNGs are references, not evidence that screens 05/06 are approved. Need design review when those screens are introduced.

### Required architecture decisions before application coding

- Which market/currencies and payment provider(s) can legally support the platform and organizer onboarding/payouts? Sandbox vs real payments must be distinguished.
- Where do Next.js, dedicated TypeScript API, workers, PostgreSQL, Redis and realtime connections run? Choose deployment target with actual timeouts/connection budgets.
- Which concrete DB ownership model is canonical (`EventSeat`, `SeatAllocation`, `ReservationItem`)? What are its unique constraints and state transitions, including `SOLD`/expiry/reclaim consistency?
- Reservation checkout grace, late provider confirmation, refund and promo quota release behavior.
- GA capacity model, versioned venue snapshots, ticket transfer/revocation, gate entry window, notification and analytics definitions.
- Quantified capacity/SLO goals (peak concurrent users, reservation throughput, p95 latency, connection count, recovery objectives); **1,000 contending requests is a test case, not proof of production capacity**.
- Node/runtime version and currently supported secure package versions should be checked when scaffolding; do not hard-code an obsolete patch.

---

## 3. Standard AI Loop — For Every Small Vertical Slice

**A. Read/plan → B. Write failure-oriented tests → C. Implement → D. Test → E. Independent review → F. Fix/retest → G. Commit → H. Update progress.**

A vertical slice must produce user-observable functionality **or** a coherent infrastructure contract with real tests. It should be small enough to review without mixing unrelated changes.

### Review tiers

| Change | Review focus |
|---|---|
| React screen/components | `vercel-react-best-practices`, `vercel-composition-patterns`, `web-design-guidelines`, functional/accessibility evidence |
| Auth, roles, API, config | `insecure-defaults`, `sharp-edges`, `differential-review`, tenant-negative tests |
| Seat inventory, payment, promo, check-in | SQL invariants, actual concurrent integration tests, idempotency, failure injection and differential review |
| Docs/plans | Requirements consistency, coverage, contradictions and traceability |
| Final release | Whole-branch review, 17 acceptance criteria, dependency/security review, measured performance and deployment verification |

**Two-pass review:** (1) **Spec compliance:** Does the implementation actually meet the relevant requirement and acceptance test? (2) **Code quality/security:** Is it safe, maintainable, resilient and free of unintended changes? An independent review should be performed when available; otherwise transparently state it was a self-review.

### Stop / escalate to the product owner only when

- New requirement, role/permission, financial rule, payment provider, deployment cost, legal/market decision or approved design direction would change.
- Data-destructive migration, real payment/payout, production access, external publication, push/merge or release is requested.
- A genuine conflict in V3/approved decisions or unverifiable safety-critical behavior blocks safe progress.
- Security reviewer finds unresolved critical/high-risk issue, or required tests cannot pass.

For ordinary code/test fixes within approved scope, **agent fixes and re-verifies autonomously**.

---

## 4. Git Commit Policy — Precisely Kab Commit Karna Hai?

**Commit at the end of a coherent, tested, reviewed task (or small vertical slice), not after each edited file and not only once after the entire project.** A stage can contain several commits. Milestone ends with a green gate and a summary, not necessarily a giant combined commit.

### Before **every** commit — mandatory checklist

- [ ] Exact planned scope delivered; no unrelated generated artifacts or accidental file changes.
- [ ] Relevant unit/integration/E2E/concurrency tests **actually ran and passed**; evidence noted.
- [ ] Lint/typecheck/build and applicable migration validation passed; if a check does not apply, state why.
- [ ] Correctness/security review completed; blocking findings resolved and retested.
- [ ] `git status --short`, `git diff --check`, and staged diff reviewed. No secrets, `.env`, credentials or large generated files.
- [ ] Docs/acceptance mapping updated if behavior or contract changed.
- [ ] Use Conventional Commit message and commit only scoped files.
- [ ] Record commit hash, verified commands, result, known limitations in `docs/PROGRESS.md` (can be in same commit or a subsequent small docs commit).

**Do NOT commit** if blocking tests fail, reviewer finds unresolved high/critical issues, database state is inconsistent, migration is unreviewed/destructive, source-of-truth was changed without approval, or results are merely claimed rather than verified. Do not use `--no-verify`, `--force`, or force-fix dependencies to conceal failures. If a task is incomplete, leave a clear WIP status; no “completed” claim. Preserve clean recovery state when possible.

### Recommended commit checkpoints / examples

| Stage | After which verified slice? | Example commit message |
|---|---|---|
| 0 | Architecture/ADRs/plan/17-AC matrix reviewed and approved | `docs: approve EventSeat V3 architecture and execution plan` |
| 1 | Scaffold, scripts, CI, Docker and test harness pass | `chore: scaffold EventSeat workspace and test infrastructure` |
| 1 | First validated database schema/migrations + constraints tests | `feat(db): add foundational schema and migrations` |
| 2 | Working auth/session + tests | `feat(auth): implement secure account authentication` |
| 2 | Organization RBAC, staff assignment and audit isolation tests | `feat(authz): enforce organization and event permissions` |
| 3 | Venue/seat map versions/event publishing tests | `feat(events): add venue versions and event publishing` |
| 3 | Discovery UI & filtering behavior/accessibility checks | `feat(discovery): build event discovery and filters` |
| 4 | Atomic reserved/GA holds, reclaim and contention tests | `feat(reservations): enforce transactional ticket inventory` |
| 4 | SSE/outbox/reconnect integration tests | `feat(realtime): synchronize seat availability reliably` |
| 5 | Order/pricing/promo allocation and limits tests | `feat(checkout): implement idempotent checkout and promos` |
| 5 | Payment webhook, outbox worker, reconciliation tests | `feat(payments): add verified fulfillment and recovery` |
| 5 | Ticket issuance/wallet/transfer/revocation tests | `feat(tickets): add QR ticket wallet and transfer` |
| 6 | Scanner + duplicate/revoked ticket tests | `feat(scanner): enforce atomic gate check-in` |
| 6 | Refunds/cancellation/admin/analytics verified slices | `feat(operations): add refunds and event operations` |
| 7 | End-to-end/load/chaos evidence and release docs (no fake passes) | `test: verify EventSeat V3 release acceptance gates` |
| 7 | Operational runbooks and release status finalized | `docs: publish verified release readiness report` |

**Commit sequencing note:** If review identifies a flaw before commit, fix within the same slice. If a later review finds a bug in an already-committed slice, use a **new fix commit**; do not rewrite shared history.

**Push policy:** Suggest pushing at successful milestone boundaries, but do not perform it without explicit instruction.

---

## 5. Agent Output Contract — Har Run Ke End Par Kya Expect Karna Hai?

Every agent response should end with this factual report:

```text
STAGE / TASK:
STATUS: PASS | BLOCKED | PARTIAL
SPEC COVERAGE: Relevant V3 sections and AC IDs
CHANGED FILES: Exact paths
IMPLEMENTED: User-visible/API/DB behavior (brief)
TESTS EXECUTED: Command — PASS/FAIL/NOT RUN — observed result
REVIEW: Reviewer, relevant skills, findings and resolutions
MIGRATIONS / ENV: What changed and whether actually applied
COMMIT: Hash + message, or NOT COMMITTED + reason
BLOCKERS / RISKS: Specific, no vague "looks good"
NEXT ACTION: Exact next task or decision needed
```

**Expected result** means verifiable files and observations, not just a polished natural-language success summary.

---

## 6. Exact Copy-Paste Prompts + Expected Deliverables

### STEP 0 — Architecture Freeze (FIRST PROMPT; no application coding)

**Goal:** Read existing baseline and convert V3 into an approved architecture and executable plan.

**Copy-paste into Claude Code or Codex:**

```text
Act as EventSeat V3's lead architect. Start in the repository root.
Read docs/SPEC.md, AGENTS.md, CLAUDE.md, design-tokens.json, skills-lock.json and inspect all design/screens/*.png. Verify that docs/SPEC.md actually contains V3 and 17 acceptance criteria. Inspect git status and current baseline commit; preserve existing files/history.

Use installed Superpowers brainstorming and writing-plans when available. Verify which installed skills/plugins are actually usable; do not pretend a plugin ran if unavailable. No application code, package installs, migrations or commits yet.

1. Identify contradictions, missing invariants, unknowns and security concerns without silently changing product scope.
2. Propose a modular-monolith design: Next.js frontend, separate TypeScript API modules, PostgreSQL/Drizzle, Redis, durable workers, SSE/realtime, and clear service ownership/deployment assumptions. Check current secure compatible versions rather than blindly pinning old ones.
3. Specify the complete logical data model and ERD, canonical seat allocation truth, partial unique indexes, transaction ordering, GA capacity, idempotent orders, promo RESERVED/REDEEMED/RELEASED, ticket ownership/transfer and outbox semantics.
4. Define state machines and exact transaction/failure boundaries for holds, expiry/reclaim, checkout, late webhook, refunds, QR check-in and realtime reconnection.
5. Explicitly identify market/payment/hosting/SLO decisions needing owner approval. Record provisional alternatives; do not make paid/external decisions silently.
6. Map ALL 17 EventSeat V3 acceptance criteria to specific tests with test level, phase, expected result, and evidence location.
7. Produce milestone-by-milestone, small-task implementation plan with review gates and local commit checkpoints following docs/AI-EXECUTION-PLAYBOOK.md if present.
8. Verify AGENTS.md vs CLAUDE.md consistency. Identify whether approved references for organizer (#5) and scanner (#6) exist.

Produce docs/ARCHITECTURE.md, docs/DECISIONS.md, docs/IMPLEMENTATION-PLAN.md, docs/ACCEPTANCE-MATRIX.md and initial docs/PROGRESS.md. Stop before scaffolding. Show a concise approval checklist and specific unresolved decisions. Do not commit until I approve Step 0.
```

**Expect:** Actual inspected-source report; logical ERD, ADRs, ownership/transactions, risk register, 7-stage task plan, AC-01..AC-17 matrix, unresolved choices. **Gate:** Product owner approves material decisions and documentation. **Commit:** After approval + docs review (message `docs: approve EventSeat V3 architecture and execution plan`); do not claim approval before received.

### STEP 1 — Project Scaffold & Database Foundation

**Goal:** Reproducible local app and schema foundation; no feature dumping.

**Prompt:**

```text
Implement Step 1 of the approved docs/IMPLEMENTATION-PLAN.md. Read docs/SPEC.md (V3), docs/ARCHITECTURE.md, docs/DECISIONS.md, docs/ACCEPTANCE-MATRIX.md, AGENTS.md, CLAUDE.md and docs/AI-EXECUTION-PLAYBOOK.md.

Use Superpowers TDD/plan execution where available. Verify supported compatible versions at execution time. Scaffold approved Next.js/TypeScript frontend, dedicated API and worker packages, Drizzle/PostgreSQL, Redis, Docker Compose/local services, strict TS, lint/typecheck/build/test scripts, safe env.example and CI. Implement ONLY foundational schemas/migrations required by the first vertical slices, while keeping the complete ERD in architecture docs. Add real database migration/constraint tests and reproducible local verification.

Do not silently change approved technology choices or add unnecessary dependencies. Perform the review and git pre-commit checklist for each coherent verified slice, then create local commits. No push or deployment. Update docs/PROGRESS.md; give exact evidence and next step.
```

**Expect:** install/build/test scripts work, local services startup instructions, typechecked frontend+API, reproducible migrations, constraint tests, clean repo diff. **Gate:** fresh install, DB migrate/reset in disposable test DB, lint, typecheck, build, automated tests pass. **Commits:** scaffold **then** schema when separately verified; not a giant untested initial dump.

### STEP 2 — Authentication, Organization Isolation & RBAC

**Prompt:**

```text
Implement Step 2 from the approved plan under EventSeat V3. Use test-driven development. First prove failing negative tests for unauthenticated access, unauthorized roles, cross-organization reads/writes, event-scoped gate staff and account/session abuse. Then implement secure email/password auth, verification/reset, sessions, OrganizationMember permissions, EventStaffAssignment guards, audit persistence and rate limiting. Use authorization server-side on every resource, not only UI hiding.

Run Trail of Bits insecure-defaults, sharp-edges and differential-review on relevant changes IF available. Independently review spec compliance then security/code quality. Fix/retest all blocking findings. Commit verified coherent auth and RBAC slices locally, never push. Update PROGRESS and relevant AC evidence; report exact executed tests.
```

**Expect:** working auth routes/forms and session lifecycle; tenant isolation negative tests; audit records; no information leakage. **Gate:** AC-01 authorization and explicit 401/403/404 behavior, reset/session abuse tests, security review. **Commits:** after auth tests, after RBAC/audit isolation tests.

### STEP 3 — Venue Builder, Event Publishing & Discovery

**Prompt:**

```text
Implement Step 3 using V3 and approved architecture. Inspect design/screens/01-discover.png and design-tokens.json; do not claim organizer reference #5 is approved unless you can inspect it. Implement venue sections, reserved seats and GA capacity, versioned venue snapshots, tier pricing, publish validation, schedule/sale lifecycle and event discovery with filters. Use safe server rendering and TanStack Query only when client-side behavior needs it; handle stale network responses with query keys/cancellation. Keep event inventory independent and prevent mutation of sold/held seat identity.

Use Vercel React best practices, composition patterns and web-design-guidelines where relevant. Add publishing/versioning, filter race, accessibility and responsive tests. Independently review, fix, retest, locally commit verified slices and update PROGRESS. Stop only if missing design reference requires a new major product/design approval; otherwise don't invent approval.
```

**Expect:** organizer can create/publish valid event, guest discovers events, inventory correctly initialized, discover screen visually reviewed against PNG. **Gate:** publish/unpublish/edit restriction tests; filters correct under rapid changes; accessibility, build, visual checks. **Commits:** event setup/versioning, then discovery UI.

### STEP 4 — Race-Free Reservation Engine & Realtime Seat Map

**Prompt:**

```text
Implement Step 4 of approved plan using PostgreSQL as the authoritative booking store. Write and run failing concurrent integration tests FIRST for a contested seat, 6-seat all-or-nothing, expired-hold reclaim, payment/expiry overlap, GA capacity, and conflicts; then build the transaction-safe reservation service with DB uniqueness and atomic ownership transitions. Do not rely on Redis NX or pub/sub to guarantee correctness. Use the approved SeatAllocation/EventSeat source-of-truth model. Implement exact 10-minute server hold, bounded checkout grace, safe retries, and commit outbox rows inside the booking transaction.

Then implement SSE or the approved transport with Redis fanout, authoritative snapshot + versioned resync on reconnect, and a performant interactive map matching 02-seat-selection.png. Do not treat React.memo as proof: profile render behavior and measure seat-map performance. Use selective relevant skills and independent review. Fix/retest, commit inventory engine and realtime/UI as separately verified slices, update PROGRESS; no push.
```

**Expect:** actual 100-request contention test in development and staged 1,000-request test for release; no duplicate allocation; 6-seat atomic behavior, GA capacity, expired reclaim; live/reconnect map behavior. **Gate:** AC-02, 03, 04, 07, 11, 16 tests with measured evidence. **Commits:** transactional inventory engine; realtime stream; seat-map UI.

### STEP 5 — Checkout, Promo, Payment, Outbox & Tickets

**Prompt:**

```text
Implement Step 5 under V3, only after the owner-approved payment market/provider choice (or an explicitly approved sandbox adapter with real charging disabled). Use TDD and inspect 03-checkout.png, 04-my-tickets.png and design tokens.

Implement server-calculated integer-minor-unit pricing, immutable order snapshot, idempotency, transactional promo quota allocation (RESERVED), fulfillment (REDEEMED) and expiry/failure release (RELEASED); enforce global/per-user quotas atomically. Test 500 concurrent attempts with usageLimit=100 and verify counters never exceed capacity. Implement signed webhook verification, duplicate/out-of-order delivery protection, late-payment reconciliation/refund handling, transactionally persisted outbox, idempotent QR ticket issuance, ticket wallet and secure transfer/revocation. Ensure no external gateway action is claimed transactional with PostgreSQL.

Run appropriate Trail of Bits security/differential review and actual integration tests. Review, fix, rerun, make scoped local commits only after verified slices; update PROGRESS and acceptance mapping. No real-money transaction, push or production deploy.
```

**Expect:** mocked/sandbox payment working (explicitly labeled), ten webhook replays → one fulfillment, late payment safe, promo 500/100 test, ticket issue/transfer/QR invalidation, checkout & wallet UI. **Gate:** AC-05, 06, 09, 17 plus end-to-end purchase subflow. **Commits:** pricing/promo, payment/outbox, ticket wallet/transfer.

### STEP 6 — Gate Scanner, Refunds, Operations & Analytics

**Prompt:**

```text
Implement Step 6 of V3. Build server-authorized event-scoped QR validation with atomic check-in, duplicate scan protection, canceled/refunded/rotated QR rejection, online-only mobile camera scanner and manual code fallback. Implement refunds, cancellations/postponements, organizer analytics, staff assignment and super-admin approval workflows according to the approved policy/provider adapter. Enforce event and organization boundaries server-side.

Treat missing approved organizer/scanner visual references as an explicit design review item, not permission to fabricate pixel fidelity. Use consistent tokens and accessibility testing. First write dual-gate concurrent QR tests and refunded-ticket negative tests. Apply relevant Trail of Bits and Vercel reviews, fix/retest, locally commit coherent scanner and operations slices only when green, then update PROGRESS and evidence.
```

**Expect:** one valid gate success under simultaneous scans; correct invalid/revoked states; refund workflow; event-level reports; staff cannot scan another event. **Gate:** AC-08, 10 and relevant AC-01, 12. **Commits:** scanner then refunds/operations/analytics.

### STEP 7 — Full Verification, Hardening & Release Decision

**Prompt:**

```text
Run Step 7 release-readiness audit against ALL 17 EventSeat V3 acceptance criteria. Do not treat unit tests alone, manual assertions, or plugin 'looks good' as release proof.

Run lint, typecheck, build, unit/integration tests, real PostgreSQL concurrency tests, 1,000 contested seat requests, 500 promo contenders/100 quota test, E2E Playwright journey (publish -> reserve -> promo -> pay in approved sandbox -> QR -> transfer -> scan), scanner collision, late webhook, Redis outage and SSE reconnect, worker restart, database failure recovery, security/tenant checks, responsive/accessibility review, migration/backup restore rehearsal (disposable environment), dependency audit, deployment smoke tests and actual load measurements against agreed targets.

Use independent whole-branch code and threat review, relevant Trail of Bits skills, and Vercel guidelines. Populate docs/ACCEPTANCE-MATRIX.md with AC-01..AC-17: status, test file, command, environment, observed result, and issue link. Create docs/RELEASE-VERIFICATION.md with security findings, SLO results, outstanding risks and release GO/NO-GO recommendation.

Do not claim 'production-ready' when payment/provider, deployment load, scanner environment or recovery tests are not genuinely verified. Do not push, merge or deploy. Only commit verified test/report additions. Report blockers and owner release decisions explicitly.
```

**Expect:** evidence-backed AC-01..17 matrix, actual load results, reproducible commands, outstanding risks, release GO/NO-GO. **Gate:** all mandatory acceptance checks pass and unresolved high/critical risks resolved; owner explicitly authorizes release. **Commits:** verified tests/reports, then runbooks. **Never auto-deploy.**

---

## 7. Acceptance Criteria Ownership Map

| AC | Focus | Main owner stage | Final proof |
|---|---|---|---|
| AC-01 | Tenant isolation | 2 | Cross-org API negative integration tests |
| AC-02 | 1,000 seat contenders | 4, 7 | Real DB contention test + measured output |
| AC-03 | 6-seat atomicity | 4 | Rollback/all-or-nothing test |
| AC-04 | Hold expiry | 4 | Server-time expiry/checkout rejection tests |
| AC-05 | Duplicate webhook | 5 | Replay 10x → one fulfillment |
| AC-06 | Late payment | 5 | Recovery/refund scenario |
| AC-07 | GA capacity | 4 | Contention with capacity invariant |
| AC-08 | Dual-gate scan | 6 | Concurrent same-QR test |
| AC-09 | Transfer ownership | 5 | QR rotation/old QR rejection |
| AC-10 | Refund/cancel | 6 | Refunded ticket rejected at gate |
| AC-11 | Realtime reconnect | 4 | Snapshot/version recovery test |
| AC-12 | Accessible responsive UI | 3–6 | A11y and device checks |
| AC-13 | Complete purchase-to-gate E2E | 7 | Playwright end-to-end test |
| AC-14 | Failure recovery | 4–7 | Redis/worker/webhook fault tests |
| AC-15 | Release verification | 7 | Lint/build/audit/load/smoke evidence |
| AC-16 | DB-enforced exclusive ownership | 4 | Expiry/webhook/seat allocation interleavings |
| AC-17 | Promo quota concurrency | 5 | 500 attempts / 100 cap / release tests |

No criterion marked PASS until test evidence exists. A blocked external integration remains **BLOCKED**, not “passed with mocked provider.”

---

## 8. What You Do / What AI Does (Minimal Human Work)

**You (product owner):** approve architecture/market/provider/hosting, missing new screen references, risky migrations or significant changes, and final production push/release. You do not need to review every function or fix every lint warning.

**Lead agent (Claude Code or Codex):** execute one approved task at a time, run tests, route specialist reviews, fix findings, make safe local commits, update progress, continue within the approved scope.

**Reviewer AI:** use a fresh context where possible, check changed files against V3 and the plan, supply reproducible findings with severity/file/line/evidence. A review is not a rubber stamp.

**If a new chat/agent session starts**, provide this resume prompt:

```text
Resume EventSeat V3 from the repository state, not from memory.
Read docs/SPEC.md, docs/AI-EXECUTION-PLAYBOOK.md, docs/ARCHITECTURE.md, docs/DECISIONS.md, docs/IMPLEMENTATION-PLAN.md, docs/ACCEPTANCE-MATRIX.md, docs/PROGRESS.md, AGENTS.md and CLAUDE.md. Inspect git log/status and actual test results. Identify the last VERIFIED commit and next incomplete task. Do not repeat completed work, overwrite uncommitted changes or assume unrun tests passed. Continue only the next approved small vertical slice with TDD, independent review, gate-based local commit and evidence-based progress update. Do not push or deploy.
```

---

## 9. Quick Reference — First Action and Every Next Action

**Right now:** Save this file as `docs/AI-EXECUTION-PLAYBOOK.md`, check it in as a **documentation-only** change if approved, and give the **STEP 0** prompt to the lead agent. Step 0 must read the actual existing files, report material decisions, and stop for architecture approval. **Do not give Step 1 until Step 0 is approved.**

**After Step 0:** approve material choices, let the lead agent locally commit the reviewed architecture documents, then execute Steps 1→7 sequentially. Each step is itself divided into small testable vertical slices and can produce more than one commit. Report evidence at every gate. Pushing/merging/deploying always require explicit authorization.

**Final success definition:** Not “AI finished the project.” It is **all 17 V3 criteria with credible, reproducible evidence; no unresolved blocking security/correctness issues; valid payment market/provider decisions; measured environment-specific readiness; and explicit product-owner release approval**.
