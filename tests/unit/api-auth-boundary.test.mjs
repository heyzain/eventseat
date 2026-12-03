import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { apiRoutes } from '../../apps/api/src/routes/router.ts';
import { accountConfig } from '../../packages/core/src/identity/config.ts';

const origin = 'https://eventseat.example';

async function send(handler, url, method = 'GET', value, requestOrigin = origin) {
  const input = Readable.from(value === undefined ? [] : [Buffer.from(JSON.stringify(value))]);
  Object.assign(input, { url, method, socket: { remoteAddress: '127.0.0.1' },
    headers: { 'content-type': 'application/json', origin: requestOrigin } });
  const response = { setHeader() {}, writeHead(code) { this.status = code; return this; }, end(content) { this.data = JSON.parse(content); } };
  await handler(input, response);
  return response;
}

test('an unauthenticated organizer or gate route never reaches the repository', async () => {
  const identity = { async resolveSession() { return null; } };
  const handler = apiRoutes(identity, {}, () => {}, origin);
  assert.equal((await send(handler, '/api/organizations')).status, 401);
  assert.equal((await send(handler, '/api/events/11111111-1111-1111-1111-111111111111/gate-access')).status, 401);
});

test('auth checks origin before invoking rate limiter or password operations', async () => {
  const handler = apiRoutes({}, {}, () => assert.fail('unexpected rate limit call'), origin);
  const response = await send(handler, '/api/auth/sign-up', 'POST', { email: 'person@example.test', password: 'long password example' }, 'https://other.example');
  assert.equal(response.status, 403);
  assert.equal(response.data.error, 'invalid_origin');
});

test('account config rejects insecure public origins and the example production key', () => {
  assert.throws(() => accountConfig({ WEB_ORIGIN: 'http://events.example', ACCOUNT_MAIL_KEY: 'a'.repeat(32) }));
  assert.throws(() => accountConfig({
    WEB_ORIGIN: 'https://events.example', ACCOUNT_MAIL_KEY: 'eventseat-local-example-key-change-before-deploy',
  }));
});
