import { accountConfig } from '../../../packages/core/src/identity/config.ts';
import { startMailCapture } from './account-mail-capture.ts';
import { createHealthServer } from '../../../packages/core/src/health-server.ts';
import { serviceConfig } from '../../../packages/core/src/service-config.ts';
import { createDependencies } from '../../../packages/db/src/dependencies.ts';
import { startInventoryJobs } from './inventory-jobs.ts';
import { startPaymentJobs } from './payment-jobs.ts';
import { stripeProvider } from '../../../packages/core/src/commerce/stripe.ts';
import { ticketSigningKey } from '../../../packages/core/src/commerce/credential.ts';

const config = serviceConfig('worker', process.env);
const dependencies = createDependencies(config.databaseUrl, config.redisUrl);
const account = accountConfig(process.env);
const path = process.env.ACCOUNT_MAIL_CAPTURE_DIR;
if (path && (!account.local || process.env.NODE_ENV === 'production')) {
  throw new Error('Mail capture is limited to local development');
}
const stopCapture = path ? startMailCapture(dependencies.pool, path, account.origin, account.key) : async () => {};
const stopInventory = startInventoryJobs(dependencies.pool, config.redisUrl);
const stripeKey = process.env.STRIPE_TEST_SECRET_KEY;
const stopPayments = stripeKey ? startPaymentJobs(dependencies.pool, stripeProvider(stripeKey, account.origin),
  ticketSigningKey(process.env.TICKET_CREDENTIAL_KEY, account.key)) : async () => {};
const server = createHealthServer('worker', dependencies);

server.listen(config.port, config.host);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => { void Promise.allSettled([stopCapture(), stopInventory(), stopPayments()]).finally(dependencies.close); });
  });
}
