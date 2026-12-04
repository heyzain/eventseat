import { discoveryStore } from '../../../packages/db/src/discovery-store.ts';
import { eventPublishingStore } from '../../../packages/db/src/event-publishing-store.ts';
import { venueStore } from '../../../packages/db/src/venue-store.ts';
import { apiRoutes } from './routes/router.ts';
import { accountConfig } from '../../../packages/core/src/identity/config.ts';
import { identityService } from '../../../packages/core/src/identity/service.ts';
import { accessStore } from '../../../packages/db/src/access-store.ts';
import { identityStore } from '../../../packages/db/src/identity-store.ts';
import { limitAccountRequest } from '../../../packages/db/src/account-rate-limit.ts';
import { createHealthServer } from '../../../packages/core/src/health-server.ts';
import { serviceConfig } from '../../../packages/core/src/service-config.ts';
import { createDependencies } from '../../../packages/db/src/dependencies.ts';
import { reservationStore } from '../../../packages/db/src/reservation-store.ts';
import { inventoryFanout } from '../../../packages/db/src/inventory-fanout.ts';
import { inventoryReadStore } from '../../../packages/db/src/inventory-read.ts';
import { inventoryStream } from './routes/inventory-stream.ts';
import { checkoutStore } from '../../../packages/db/src/checkout-store.ts';
import { enqueueVerifiedEvent } from '../../../packages/db/src/payment-store.ts';
import { walletStore } from '../../../packages/db/src/wallet-store.ts';
import { ticketSigningKey } from '../../../packages/core/src/commerce/credential.ts';

const config = serviceConfig('api', process.env);
const dependencies = createDependencies(config.databaseUrl, config.redisUrl);
const account = accountConfig(process.env);
const fanout = inventoryFanout(config.redisUrl);
const stream = inventoryStream(inventoryReadStore(dependencies.pool), fanout);
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
if (webhookSecret && !/^whsec_[a-zA-Z0-9]+$/.test(webhookSecret)) throw new Error('Invalid Stripe webhook signing secret');
const routes = apiRoutes(
  identityService(identityStore(dependencies.pool), account.key),
  accessStore(dependencies.pool),
  (operation, address, email) => limitAccountRequest(config.redisUrl, operation, address, email),
  account.origin,
  { venues: venueStore(dependencies.pool), events: eventPublishingStore(dependencies.pool), discovery: discoveryStore(dependencies.pool) },
  reservationStore(dependencies.pool, Number(process.env.INVENTORY_ACCOUNT_HOLD_CAP ?? 2)),
  stream,
  checkoutStore(dependencies.pool),
  webhookSecret ? { secret: webhookSecret, enqueue: (id, event) => enqueueVerifiedEvent(dependencies.pool, id, event) } : undefined,
  walletStore(dependencies.pool, ticketSigningKey(process.env.TICKET_CREDENTIAL_KEY, account.key)),
);
const server = createHealthServer('api', dependencies, routes);
server.requestTimeout = 10_000;
server.headersTimeout = 5_000;

server.listen(config.port, config.host);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stream.close();
    fanout.close();
    server.close(() => { void dependencies.close(); });
  });
}
