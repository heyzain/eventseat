import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkReadiness } from '../../packages/core/src/readiness.ts';

test('readiness requires both dependencies and keeps failure details private', async () => {
  assert.deepEqual(await checkReadiness(async () => {}, async () => {}), {
    status: 'ready', database: 'ok', redis: 'ok',
  });
  assert.deepEqual(await checkReadiness(async () => {
    throw new Error('private connection details');
  }, async () => {}), {
    status: 'unavailable', database: 'unavailable', redis: 'ok',
  });
});

test('readiness reports a synchronous probe failure and still calls the other probe', async () => {
  const report = await checkReadiness(
    () => { throw new Error('probe failed'); },
    async () => { throw new Error('Redis unreachable'); },
  );
  assert.deepEqual(report, {
    status: 'unavailable', database: 'unavailable', redis: 'unavailable',
  });
});
