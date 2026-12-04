import assert from 'node:assert/strict';
import { test } from 'node:test';

test('checkout rounds percentage discounts half-up in integer minor units', async () => {
  const { priceCheckout } = await import('../../packages/core/src/commerce/pricing.ts');
  assert.deepEqual(priceCheckout('USD', [{ quantity: 3, price_minor: 101 }], 5000), {
    currency: 'USD', subtotalMinor: 303, discountMinor: 152, feesMinor: 0, taxMinor: 0, totalMinor: 151,
  });
  assert.equal(priceCheckout('USD', [{ quantity: 6, price_minor: 2_147_483_647 }], 1).totalMinor, 12_883_613_392);
});
