import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLayout, parseEvent, buildInventory, saleStatus } from '../../packages/core/src/publishing/rules.ts';
import { discoveryFilters } from '../../packages/contracts/src/discovery.ts';

const seat = { row: 'A', number: '1', x: 10, y: 20, accessible: false };
const layout = { sections: [
  { name: 'Orchestra', type: 'RESERVED', seats: [seat] },
  { name: 'Floor', type: 'GENERAL_ADMISSION', capacity: 200 },
] };
const input = {
  venueId: '55555555-5555-4555-8555-555555555555', versionId: '11111111-1111-4111-8111-111111111111',
  title: 'Evening show', category: 'Live Music', description: 'Music at the hall', currency: 'PKR',
  saleStartsAt: '2027-01-01T09:00:00Z', saleEndsAt: '2027-01-02T09:00:00Z',
  eventStartsAt: '2027-01-02T10:00:00Z', eventEndsAt: '2027-01-02T12:00:00Z',
  tiers: [{ name: 'General', priceMinor: 250000, colorHex: '#C5F59B' }],
  sections: [{ name: 'Orchestra', tier: 'General' }, { name: 'Floor', tier: 'General' }],
};

test('venue validation rejects duplicate seats and invalid coordinates/GA capacity', () => {
  assert.equal(parseLayout(layout).sections.length, 2);
  for (const seats of [[seat, { ...seat }], [{ ...seat, x: -1 }]]) {
    assert.throws(() => parseLayout({ sections: [{ name: 'A', type: 'RESERVED', seats }] }), { status: 400 });
  }
  assert.throws(() => parseLayout({ sections: [{ name: 'A', type: 'GENERAL_ADMISSION', capacity: 0 }] }), { status: 400 });
});

test('publishing requires solid tier references and integer prices with ordered schedule', () => {
  assert.equal(buildInventory(parseLayout(layout), parseEvent(input)).length, 2);
  assert.throws(() => parseEvent({ ...input, saleEndsAt: input.eventEndsAt }), { status: 400 });
  assert.throws(() => parseEvent({ ...input, eventStartsAt: '2027-02-30T10:00:00Z' }), { status: 400 });
  assert.throws(() => parseEvent({ ...input, tiers: [{ ...input.tiers[0], priceMinor: 2.5 }] }), { status: 400 });
  assert.throws(() => buildInventory(parseLayout(layout), parseEvent({ ...input, sections: [{ name: 'Floor', tier: 'General' }] })), { status: 400 });
  assert.throws(() => parseEvent({ ...input, sections: [{ name: 'Floor', tier: 'Missing' }] }), { status: 400 });
});

test('sale lifecycle uses server time and explicit status precedence', () => {
  const dates = { saleStarts: 10, saleEnds: 20, eventEnds: 30 };
  assert.equal(saleStatus('PUBLISHED', dates, 9, true), 'COMING_SOON');
  assert.equal(saleStatus('PUBLISHED', dates, 10, true), 'ON_SALE');
  assert.equal(saleStatus('PUBLISHED', dates, 12, false), 'SOLD_OUT');
  assert.equal(saleStatus('PUBLISHED', dates, 20, true), 'SALES_CLOSED');
  assert.equal(saleStatus('PUBLISHED', dates, 30, true), 'COMPLETED');
  assert.equal(saleStatus('SALES_PAUSED', dates, 12, true), 'SALES_PAUSED');
  assert.equal(saleStatus('CANCELED', dates, 12, true), 'CANCELED');
});

test('filter snapshots are deterministic and preserve the newest request identity without shared state', () => {
  const older = discoveryFilters(new URLSearchParams('q=%20Jazz%20&city=Lahore&page=2'));
  const newer = discoveryFilters(new URLSearchParams('city=Karachi&q=Rock&date=2027-02-30&page=0'));
  assert.deepEqual(older, { q: 'Jazz', city: 'Lahore', category: '', date: '', page: 2 });
  assert.deepEqual(newer, { q: 'Rock', city: 'Karachi', category: '', date: '', page: 1 });
});
