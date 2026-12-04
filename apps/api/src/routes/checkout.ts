import type { IncomingMessage } from 'node:http';
import type { checkoutStore } from '../../../../packages/db/src/checkout-store.ts';
import { reservationKey } from '../../../../packages/core/src/inventory/selection.ts';
import { AccessError } from '../../../../packages/core/src/identity/credentials.ts';

export async function checkoutRoute(request: IncomingMessage, path: string, store: ReturnType<typeof checkoutStore>,
  buyer: () => Promise<string>, body: (request: IncomingMessage) => Promise<Record<string, unknown>>,
  identifier: (value: unknown) => string, paymentsEnabled: boolean) {
  const match = /^\/api\/events\/([^/]+)\/reservations\/([^/]+)\/checkout(\/quote)?$/.exec(path);
  if (!match) return null;
  const event = identifier(match[1]);
  const reservation = identifier(match[2]);
  if (request.method === 'GET' && !match[3]) return { status: 200, data: await store.get(event, reservation, await buyer()) };
  if (request.method !== 'POST') return null;
  const actor = await buyer();
  if (match[3]) return { status: 200, data: await store.preview(event, reservation, actor, (await body(request)).promoCode) };
  if (!paymentsEnabled) throw new AccessError(503, 'payments_unavailable');
  const key = reservationKey(request.headers['idempotency-key']);
  return { status: 201, data: await store.create(event, reservation, actor, key, await body(request)) };
}
