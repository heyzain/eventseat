# EventSeat local development

Prerequisites for workstation checks are Node.js 24.22.3 or newer in the Node 24 line, npm 11, and npm registry access. Run from the repository root.

## Verify on Windows without Docker

If the lockfile is absent, run `npm install --package-lock-only --ignore-scripts` with registry access and review the generated lockfile. Then run:

~~~powershell
npm ci
npm audit --audit-level=high
npm run lint
npm run typecheck
npm run build
npm run test:unit
~~~

These commands require no local `.env`. For the database and service checks, the hosted GitHub Actions workflow copies `.env.example` to a temporary `.env`, starts disposable PostgreSQL and Redis, and runs migrations, real database tests, and smoke tests. This path requires no repository secrets for Step 1. Commit the lockfile so CI can use `npm ci`.

## Run service checks locally with existing services

If you already have a disposable PostgreSQL server and Redis, create `.env` from `.env.example` and replace the example URLs. Provision the PostgreSQL database names, roles, grants and search paths shown in `infra/postgres/init.sql`. Use separate development and test databases. The migrations expect `eventseat_migrator`, and the integration suite checks the role names and the `eventseat_test` database.

| Environment variables | Used by |
|---|---|
| `MIGRATOR_DATABASE_URL` | `npm run db:migrate` against the development database |
| `API_DATABASE_URL`, `WORKER_DATABASE_URL`, `REDIS_URL` | API and worker dependency readiness checks |
| `TEST_DATABASE_URL`, `TEST_API_DATABASE_URL`, `TEST_WORKER_DATABASE_URL` | PostgreSQL integration tests on the same test server, as migrator, API and worker respectively |

The test suite applies the migration twice to a new random schema, checks constraints and permissions, and drops the schema it created. Run `npm run db:migrate` and `npm run test:integration` before starting the services. The five standalone password variables in the example configure the Compose containers. You can omit them when using existing services. Keep `.env` local. Stripe credentials come with the payment phase.

If using Compose locally, copy `.env.example` to `.env` and run `docker compose up -d --wait` before the migration and integration commands.

After building, start each process in its own terminal at the repository root:

| Service | Start | Health |
|---|---|---|
| Web | `npm run start:web` | `http://127.0.0.1:3000/healthz` |
| API | `npm run start:api` | `http://127.0.0.1:3001/healthz` and `/readyz` |
| Worker | `npm run start:worker` | `http://127.0.0.1:3002/healthz` and `/readyz` |

Run `npm run smoke` from a fourth terminal. Use `npm run dev:web`, `npm run dev:api` or `npm run dev:worker` during development. The concurrency, E2E and load commands report a missing suite until tests are added. A test command accepts explicit test files after `--`.

## Add a migration

The baseline uses reviewed custom SQL in a Drizzle journal. Generate the next custom migration with npm run db:generate:custom -- --name=<name>, review the SQL and keep the TypeScript schema in sync. Extend the real database tests when adding a constraint. Apply migrations through `npm run db:migrate` with the migration role. The runner serializes migration execution using a PostgreSQL session lock. The included bootstrap, test and CI workflows target disposable databases.

Stop the processes with Ctrl+C and use `docker compose down` to stop local dependencies.

## Step 2 account setup

Copy the account settings from `.env.example` into your local settings if you already had an `.env`. Open the web app at `http://127.0.0.1:3000` so it matches `WEB_ORIGIN`. For a different origin, update the config explicitly. Next.js forwards browser API requests to `EVENTSEAT_API_ORIGIN` (default `http://127.0.0.1:3001`). PostgreSQL and Redis must be running and migrations applied before testing account flows.

For local capture only, the worker places verification and reset messages in `artifacts/mail`. Open the link from the matching JSON message. The files contain live local links and are Git-ignored. The example mail signing key is for loopback development. Production requires an HTTPS origin, a private key, an actual email delivery adapter, and trusted ingress per-client throttling. The API currently uses the socket peer as the address key. Behind the Next proxy, the address budget is shared.

## Step 3 publishing and discovery

The organizer workspace is at `/organizer`. The account can create an organization, a venue and a layout draft. Save the layout before publishing its immutable version. Use that version to configure every section's pricing, save the event draft, then publish it from an approved organization. CI uses disposable organization approval fixtures. Production approval remains an admin operation.

The public catalog is at `/`. Use the URL-backed search and category filters, then open an event's details. The Chrome smoke test can run after `npm run build`. Set `BROWSER_EXECUTABLE` to a local Chrome or Chromium executable and run `npm run test:e2e`. The test starts its own Next.js process and uses an isolated browser profile and synthetic service responses. Verify CI also runs the real PostgreSQL publishing and discovery assertions.

## Step 4 inventory and realtime

Run `npm run test:concurrency` against the disposable PostgreSQL fixture to exercise reservation contention, expiry, caps and SSE recovery. Set `REDIS_URL` to a local or disposable Redis instance to exercise the worker-to-API Pub/Sub round trip and run the account integration suite. Booking has a Redis-backed buyer throttle. Per-client IP throttling behind the public proxy still needs trusted ingress configuration.

For React render measurements, set `INVENTORY_PROFILE=1` for both `npm run build` and `npm run test:e2e`. The browser test prints the p95 selection commit and interaction-to-two-frames timings on a 540-seat fixture and checks that one seat DOM node changes. It also verifies that holds stay disabled during reconnect until the browser has synchronized to the stream watermark.

## Step 5 test checkout and wallet

Apply the commerce migrations to the local development database. Use a Stripe sandbox or test-mode account and put its test secret key in `STRIPE_TEST_SECRET_KEY`. Run the Stripe CLI listener and put the listener's signing secret in `STRIPE_WEBHOOK_SECRET` before starting the API and worker. The app accepts test Stripe keys and rejects live Checkout Sessions and connected-account webhooks.

~~~powershell
stripe listen --events checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed --forward-to http://127.0.0.1:3001/api/webhooks/stripe
~~~

Use a published event with a positive price in a currency supported by the test account. The organizer event editor can save a percentage discount and total and per-buyer caps. Hold a seat or GA ticket from a verified buyer account, continue to checkout, then pay on Stripe's hosted page using a test card. The order changes state when the worker processes a verified event or retrieves the paid Session from Stripe. Compare the receipt and QR in **My tickets**. To exercise transfer, sign in with the verified recipient account, accept the incoming invitation, and verify the new pass. The previous pass's credential hash should no longer match the ticket.

The same stable `TICKET_CREDENTIAL_KEY` must be configured on the API and worker if you set it. Local development can use the existing account signing key for the domain-separated ticket credentials. Keep the key available for the lifetime of any passes it issued. Local receipt delivery writes `receipt-*.json` to `ACCOUNT_MAIL_CAPTURE_DIR`. A delivery failure leaves the committed order and tickets available and the receipt queued for retry.

The test price policy uses zero additional fees and taxes and requires a positive payable total. EventSeat's reservation deadline remains authoritative even when Stripe's hosted Session is still open. The worker expires stale Sessions and records any captured payment that cannot be applied for refund recovery. The browser and PostgreSQL test suites exercise this flow with fixtures. Use the sandbox run above to verify the external Stripe round trip. [Stripe CLI webhook guide](https://docs.stripe.com/webhooks/test) · [Stripe test cards](https://docs.stripe.com/testing)
