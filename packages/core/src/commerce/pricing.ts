import { createHash } from 'node:crypto';
import type { CheckoutPrice } from '../../../contracts/src/checkout.ts';
import { AccessError } from '../identity/credentials.ts';

export function priceCheckout(currency: string, items: { quantity: number; price_minor: number }[], discountBps: number): CheckoutPrice {
  const subtotal = items.reduce((sum, item) => sum + BigInt(item.quantity) * BigInt(item.price_minor), 0n);
  const discount = (subtotal * BigInt(discountBps) + 5000n) / 10000n;
  return { currency, subtotalMinor: Number(subtotal), discountMinor: Number(discount), feesMinor: 0, taxMinor: 0,
    totalMinor: Number(subtotal - discount) };
}

export function normalizePromo(value: unknown) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new AccessError(400, 'invalid_promo');
  const code = value.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,32}$/.test(code)) throw new AccessError(400, 'invalid_promo');
  return code;
}

export function quoteFingerprint(reservation: string, promo: string | null, price: CheckoutPrice) {
  return createHash('sha256').update(JSON.stringify([reservation, promo, price])).digest('hex');
}

export function parsePromo(input: Record<string, unknown>) {
  const code = normalizePromo(input.code);
  const { discountBps, usageLimit, perBuyerLimit, active } = input;
  const endsAt = input.endsAt == null || input.endsAt === '' ? null
    : typeof input.endsAt === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(input.endsAt) ? new Date(input.endsAt) : new Date(NaN);
  const integer = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
  if (!code || !integer(discountBps, 10000) || !integer(usageLimit, 1000000) || !integer(perBuyerLimit, usageLimit) ||
      typeof active !== 'boolean' || (endsAt && !Number.isFinite(+endsAt))) throw new AccessError(400, 'invalid_promo_configuration');
  return { code, discountBps, usageLimit, perBuyerLimit, active, endsAt };
}
