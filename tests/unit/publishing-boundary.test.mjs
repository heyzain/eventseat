import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { apiRoutes } from '../../apps/api/src/routes/router.ts';

const origin = 'https://eventseat.example';
const id = 'f138e091-9545-4fa9-9b13-4d72cd4f036c';

async function send(handler, path, method = 'GET', data, requestOrigin = origin) {
  const request = Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))]);
  Object.assign(request, { url: path, method, socket: { remoteAddress: '127.0.0.1' },
    headers: { 'content-type': 'application/json', origin: requestOrigin } });
  const response = {
    writeHead(code) { this.status = code; return this; },
    end(content) { this.body = JSON.parse(content); },
  };
  await handler(request, response);
  return response;
}

test('discovery normalizes filters and uses the public catalog without a session lookup', async () => {
  const handler = apiRoutes({}, {}, () => {}, origin, {
    discovery: { async list(filters) { return { filters }; }, async details() { return null; } },
  });
  const result = await send(handler, '/api/discover?city=%20Lahore%20&page=3');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.filters, { q: '', city: 'Lahore', category: '', date: '', page: 3 });
  assert.equal((await send(handler, '/api/discover/' + id)).status, 404);
});

test('publishing requires identity before repository access and enforces write origin', async () => {
  const handler = apiRoutes({ async resolveSession() { return null; } }, {}, () => {}, origin, {});
  const path = '/api/organizations/' + id + '/publishing/events/' + id + '/publish';
  assert.equal((await send(handler, path, 'POST', {})).status, 401);
  assert.equal((await send(handler, path, 'POST', {}, 'https://another.example')).status, 403);
});
