import type { Pool } from 'pg';
import { reservationStore } from '../../../packages/db/src/reservation-store.ts';
import { publishInventoryOutbox } from '../../../packages/db/src/inventory-fanout.ts';
import { checkoutStore } from '../../../packages/db/src/checkout-store.ts';

export function startInventoryJobs(pool: Pool, redisUrl: string) {
  const inventory = reservationStore(pool);
  const checkout = checkoutStore(pool);
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    running ??= Promise.allSettled([inventory.sweep(), publishInventoryOutbox(pool, redisUrl), checkout.sweep()]).then((outcomes) => {
      if (outcomes[0].status === 'rejected') process.stderr.write('Inventory expiry sweep failed.\n');
      if (outcomes[1].status === 'rejected') process.stderr.write('Inventory outbox delivery deferred.\n');
      if (outcomes[2].status === 'rejected') process.stderr.write('Promo expiry sweep failed.\n');
    }).finally(() => { running = undefined; });
  }, 2000);
  timer.unref();
  return async () => { clearInterval(timer); await running; };
}
