import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

async function until(read, message) {
  for (let i = 0; i < 100; i += 1) {
    const value = await read().catch(() => null);
    if (value) return value;
    await delay(100);
  }
  throw new Error(message);
}

test('discovery, organizer, 540-seat selection, checkout retry, and wallet QR', { timeout: 120000 }, async (t) => {
  const chrome = process.env.BROWSER_EXECUTABLE;
  assert.ok(chrome, 'Set BROWSER_EXECUTABLE to Chromium or Chrome');
  let olderRequested = false;
  const organizationId = 'f138e091-9545-4fa9-9b13-4d72cd4f036c';
  const organizerPaths = ['/api/organizations', `/api/organizations/${organizationId}/publishing/venues`,
    `/api/organizations/${organizationId}/events`];
  const organizerRequests = new Map();
  const session = { name: 'eventseat_session', value: 'synthetic-e2e' };
  const inventoryPath = `/api/events/${organizationId}/inventory`;
  const reservation = 'f56605d6-60b3-4e42-926b-a545b5cdbafa';
  const checkoutPath = `/api/events/${organizationId}/reservations/${reservation}/checkout`;
  const checkoutRequests = [];
  const walletRequests = [];
  let checkoutState = null;
  let pauseCheckoutPolling = false;
  const walletTicket = 'a91f0224-8c04-4492-b089-534b9deff4ae';
  const streams = new Map();
  const seatStatuses = new Map();
  let snapshotReads = 0;
  let revision = 0;
  const ready = (response) => response.write(`event: ready\ndata: ${JSON.stringify({ revision, bookable: true })}\n\n`);
  const delta = (response, id, seats) => response.write(
    `id: ${id}\nevent: inventory\ndata: ${JSON.stringify({ seats, refresh: false })}\n\n`,
  );
  const mock = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const q = url.searchParams.get('q');
    if (q === 'Older') {
      olderRequested = true;
      await delay(1200);
    }
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/api/auth/session' || url.pathname.startsWith(checkoutPath) || url.pathname.startsWith('/api/my-tickets')) {
      if (url.pathname.startsWith('/api/my-tickets')) walletRequests.push({ path: url.pathname, cookiePresent: Boolean(request.headers.cookie) });
      if (request.headers.cookie !== `${session.name}=${session.value}`) {
        response.writeHead(401).end(JSON.stringify({ error: 'authentication_required' }));
        return;
      }
      if (url.pathname === '/api/auth/session') return response.end(JSON.stringify({ email: 'buyer@example.test', verified: true }));
      const clock = { serverTime: new Date().toISOString(), deadlineAt: new Date(Date.now() + 60000).toISOString() };
      const tickets = [{ id: walletTicket, section: 'Orchestra', tier: 'Main', row: 'A', seat: '1', quantity: 1 }];
      const price = { currency: 'PKR', subtotalMinor: 50000, discountMinor: 0, feesMinor: 0, taxMinor: 0, totalMinor: 50000 };
      const order = { ...clock, id: reservation, tickets, price, status: checkoutState,
        paymentUrl: checkoutState === 'PENDING' ? 'https://checkout.stripe.com/c/pay/fixture' : null };
      if (url.pathname === checkoutPath && request.method === 'GET') {
        if (pauseCheckoutPolling) await delay(5000);
        return checkoutState ? response.end(JSON.stringify(order)) : response.writeHead(404).end(JSON.stringify({ error: 'not_found' }));
      }
      if (url.pathname.startsWith(checkoutPath)) {
        const bytes = [];
        for await (const part of request) bytes.push(part);
        const body = JSON.parse(Buffer.concat(bytes));
        if (url.pathname.endsWith('/quote')) {
          const promo = body.promoCode === 'EARLY';
          return response.end(JSON.stringify({ ...clock, tickets, price: promo ? { ...price, discountMinor: 5000, totalMinor: 45000 } : price,
            promoCode: promo ? 'EARLY' : null, quoteKey: (promo ? 'b' : 'a').repeat(64) }));
        }
        checkoutRequests.push({ key: request.headers['idempotency-key'], promo: body.promoCode });
        await delay(150);
        if (body.promoCode) return response.writeHead(409).end(JSON.stringify({ error: 'promo_unavailable' }));
        if (checkoutRequests.length === 2) return response.writeHead(503).end(JSON.stringify({ error: 'try_again' }));
        checkoutState = 'PENDING';
        return response.end(JSON.stringify({ ...order, status: checkoutState, paymentUrl: 'https://checkout.stripe.com/c/pay/fixture' }));
      }
      if (url.pathname.endsWith('/credential')) return response.end(JSON.stringify({ token: 'A'.repeat(43) }));
      return response.end(JSON.stringify({ incoming: [], receipts: [], tickets: [{ ...tickets[0], venue: 'Arts Hall', title: 'Opening concert',
        eventId: organizationId, startsAt: '2027-05-01T18:00:00Z', timezone: 'Asia/Karachi', status: 'ACTIVE', canTransfer: true, past: false }] }));
    }
    if (organizerPaths.includes(url.pathname)) {
      const authenticated = request.headers.cookie === `${session.name}=${session.value}`;
      organizerRequests.set(url.pathname, authenticated);
      if (!authenticated) response.statusCode = 401;
      const items = authenticated && url.pathname === '/api/organizations'
        ? [{ id: organizationId, name: 'Example Organization', verified_status: 'APPROVED', member_role: 'OWNER' }]
        : [];
      response.end(JSON.stringify({ items }));
      return;
    }
    const items = [{
      id: 'f138e091-9545-4fa9-9b13-4d72cd4f036c', title: q ? q + ' concert' : 'Opening concert',
      category: 'Live Music', venue: 'Arts Hall', city: 'Lahore', timezone: 'Asia/Karachi',
      startsAt: '2027-05-01T18:00:00Z', endsAt: '2027-05-01T21:00:00Z', currency: 'PKR',
      status: 'ON_SALE', priceMinor: 50000, maxPriceMinor: 100000,
    }];
    if (url.pathname === '/api/discover/' + organizationId) {
      return response.end(JSON.stringify({ ...items[0], description: 'Live performance at Arts Hall' }));
    }
    if (url.pathname === inventoryPath + '/stream') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      response.write(': connected\n\n');
      streams.set(response, Number(request.headers['last-event-id'] ?? url.searchParams.get('since')));
      response.once('close', () => streams.delete(response));
      if (revision === 0) ready(response);
      return;
    }
    if (url.pathname === inventoryPath) {
      snapshotReads += 1;
      const sections = ['Orchestra', 'Mezzanine', 'Balcony'].map((name, i) => ({ id: String(i), name, stand: 'Main', type: 'RESERVED' }));
      const seats = sections.flatMap(({ id }) => Array.from({ length: 180 }, (_, i) => ({
        id: id + '-' + i, sectionId: id, tierId: 'main', row: String(Math.floor(i / 18) + 1), number: String(i % 18 + 1),
        x: i % 18 * 24, y: Math.floor(i / 18) * 24, accessible: i === 0, status: seatStatuses.get(id + '-' + i) ?? 'AVAILABLE',
      })));
      return response.end(JSON.stringify({ revision, serverTime: new Date().toISOString(), currency: 'PKR',
        sections, seats, tiers: [{ id: 'main', name: 'Main', color: '#C5F59B', priceMinor: 50000, available: null }],
        generalAdmission: [], bookable: true,
      }));
    }
    response.end(JSON.stringify({ items, hasMore: false }));
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => { mock.closeAllConnections(); mock.close(); });

  const webPort = process.env.DISCOVERY_TEST_PORT ?? '3319';
  const base = 'http://127.0.0.1:' + webPort;
  const app = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', webPort], {
    cwd: resolve('apps/web'),
    env: { ...process.env, EVENTSEAT_API_ORIGIN: 'http://127.0.0.1:' + mock.address().port },
    stdio: 'ignore',
  });
  await once(app, 'spawn');
  t.after(() => app.kill());
  await until(async () => (await fetch(base + '/healthz', { signal: AbortSignal.timeout(600) })).ok, 'Start requires the built Next.js app');

  const download = await fetch(`${base}/api/ticket-pass/${walletTicket}?download`, { headers: { Cookie: `${session.name}=${session.value}` } });
  assert.equal(download.status, 200, `The authenticated QR download should succeed (${JSON.stringify(walletRequests)})`);
  assert.equal(download.headers.get('content-type'), 'image/png');
  assert.match(download.headers.get('cache-control'), /no-store/);
  assert.match(download.headers.get('content-disposition'), /^attachment/);
  const png = Buffer.from(await download.arrayBuffer());
  assert.equal(png.readUInt32BE(16), 480, 'The QR PNG should be 480 px wide');
  const anonymous = await fetch(`${base}/api/ticket-pass/${walletTicket}`);
  assert.equal(anonymous.status, 401);

  const tickets = base + '/events/' + organizationId + '/tickets';
  const landing = await fetch(tickets, { signal: AbortSignal.timeout(10000) });
  assert.equal(landing.status, 200);
  assert.equal((await landing.text()).match(/data-seat-id="/g)?.length, 540);
  const snapshot = await fetch(base + inventoryPath, { signal: AbortSignal.timeout(5000) });
  assert.equal(snapshot.status, 200, 'The snapshot should use the configured runtime inventory upstream');
  assert.equal((await snapshot.json()).seats.length, 540);
  const stream = await fetch(base + inventoryPath + '/stream?since=99', {
    headers: { 'Last-Event-ID': '0' }, signal: AbortSignal.timeout(5000),
  });
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
  const reader = stream.body.getReader();
  try {
    const decoder = new TextDecoder();
    let frames = '';
    while (!frames.includes('event: ready\n')) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      frames += decoder.decode(value, { stream: true });
    }
    assert.match(frames, /"revision":0,"bookable":true/);
    await until(async () => [...streams.values()].includes(0), 'Upstream did not receive the resume cursor');
  } finally {
    await reader.cancel();
  }
  await until(async () => streams.size === 0, 'Canceling the proxy stream should release the upstream connection');
  t.diagnostic('Built Next.js HTTP checks passed for 540 SSR seats, snapshot, SSE readiness, and upstream cancellation.');

  const profile = await mkdtemp(join(tmpdir(), 'eventseat-browser-'));
  const browser = spawn(chrome, ['--headless', '--disable-dev-shm-usage', '--no-first-run', '--remote-debugging-port=0',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []), '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  t.after(async () => {
    if (browser.pid && browser.exitCode === null && !browser.signalCode) {
      const stopped = once(browser, 'exit');
      browser.kill();
      await stopped;
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  await once(browser, 'spawn');
  const port = await until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0], 'Chromium debugging did not start');
  const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
  t.after(() => socket.close());
  await once(socket, 'open');
  let sequence = 0;
  function send(method, params = {}) {
    const id = ++sequence;
    return new Promise((done, reject) => {
      const timeout = setTimeout(() => {
        socket.removeEventListener('message', receive);
        reject(new Error('Browser command timed out: ' + method));
      }, 2500);
      function receive(message) {
        const value = JSON.parse(message.data);
        if (value.id !== id) return;
        clearTimeout(timeout);
        socket.removeEventListener('message', receive);
        if (value.error) reject(new Error(value.error.message));
        else done(value.result);
      }
      socket.addEventListener('message', receive);
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression, awaitPromise = false) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  }
  await send('Page.navigate', { url: base });
  await until(() => evaluate("document.querySelector('h3')?.textContent === 'Opening concert'"), 'Server-rendered event is missing');
  await send('Page.bringToFront');
  await until(() => evaluate("document.readyState === 'complete'"), 'Discovery document did not finish loading');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('a[href], button, input, select, [tabindex]'))
    .find((node) => node.tabIndex >= 0 && !node.disabled && node.getClientRects().length)?.textContent`), 'Skip to events');

  // Begin at the first header link, so reverse-tab tests keyboard access
  // independently of the headless browser's initial focus navigation point.
  assert.equal(await evaluate(`(() => {
    const headerLink = document.querySelector('header a[href="/"]');
    headerLink?.focus();
    return headerLink === document.activeElement;
  })()`), true);
  async function pressKey(key, windowsVirtualKeyCode, modifiers = 0) {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode, modifiers });
    }
  }
  await pressKey('Tab', 9, 8);
  assert.equal(await evaluate('document.activeElement.textContent'), 'Skip to events');
  await pressKey('Enter', 13);
  await until(() => evaluate("document.activeElement.id === 'events'"), 'Skip link did not focus the event results');
  assert.equal(await evaluate("Array.from(document.querySelectorAll('.discovery-search input:not([type=hidden])')).every((input) => input.labels.length > 0)"), true);
  for (const width of [390, 1440]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  }
  const apply = (value) => evaluate(`(() => {
    const input = document.querySelector('input[name=q]');
    if (!input) return false;
    input.value = ${JSON.stringify(value)};
    input.form.requestSubmit();
    return true;
  })()`);
  await until(() => apply('Older'), 'The search form was unavailable');
  await until(async () => olderRequested, 'The slow search never reached the server');
  if (!await apply('Newer')) await send('Page.navigate', { url: `${base}/?q=Newer` });
  await until(() => evaluate("location.search.includes('Newer') && document.querySelector('h3')?.textContent === 'Newer concert'"), 'The newest search was not shown');
  await delay(1400);
  assert.equal(await evaluate("document.querySelector('h3')?.textContent"), 'Newer concert');

  const organizerUrl = base + '/organizer';
  const { success } = await send('Network.setCookie', { ...session, url: organizerUrl, path: '/', httpOnly: true });
  assert.equal(success, true, 'Chrome rejected the Organizer session cookie');
  const { cookies } = await send('Network.getCookies', { urls: [organizerUrl] });
  assert.ok(cookies.some(({ name, value }) => name === session.name && value === session.value),
    'Chrome did not store the session cookie for the Organizer URL');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
  const navigation = await send('Page.navigate', { url: organizerUrl });
  assert.equal(navigation.errorText, undefined, 'Chrome could not navigate to the Organizer page');
  await until(() => evaluate("location.pathname === '/organizer' && document.readyState === 'complete'"),
    'Organizer page did not finish loading');
  for (const path of organizerPaths) {
    assert.equal(organizerRequests.get(path), true, `Organizer API did not receive the session at ${path}`);
  }
  assert.equal(await evaluate("document.querySelector('h1')?.textContent"), 'Organizer workspace');
  const readVenueField = () => evaluate(`Array.from(document.querySelectorAll('.organizer-panel input[name=name]')).map(
    (input) => ({
      visible: input.getClientRects().length > 0 && getComputedStyle(input).visibility === 'visible',
      labels: Array.from(input.labels ?? [], (label) => label.textContent.replace(/\\s+/g, ' ').trim()),
    })
  )`);
  try {
    await until(async () => (await readVenueField()).some(({ visible, labels }) => visible && labels.includes('Venue name')),
      'Organizer did not render the labelled Venue name field');
  } catch (error) {
    const fields = await readVenueField();
    const headings = await evaluate("Array.from(document.querySelectorAll('main h1, main h2, main [role=alert]'), (node) => node.textContent.trim())");
    t.diagnostic(`Organizer render on failure: ${JSON.stringify({ fields, headings })}`);
    throw error;
  }
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  assert.equal(await evaluate("Array.from(document.querySelectorAll('.organizer-panel input,.organizer-panel select')).every((input) => input.labels.length > 0)"), true);

  await send('Page.navigate', { url: tickets });
  await until(() => evaluate("document.readyState === 'complete' && document.querySelectorAll('[data-seat-id]').length === 540"), '540-seat fixture did not render');
  await until(() => evaluate("document.querySelector('.ticket-map-heading [role=status]')?.textContent === 'Live availability'"),
    'Seat picker did not receive the initial stream readiness marker');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 800, deviceScaleFactor: 1, mobile: false });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await evaluate("document.querySelector('[data-seat-id]').focus()");
  await pressKey('ArrowRight', 39);
  assert.equal(await evaluate("document.activeElement.getAttribute('data-seat-id')"), '0-1');
  const measurements = await evaluate(`(async () => {
    const timing = [];
    const touched = new Set();
    const seat = document.querySelector('[data-seat-id="0-1"]');
    const inspect = (records) => records.forEach(record => touched.add(record.target.dataset.seatId));
    const observer = new MutationObserver(inspect);
    observer.observe(document.querySelector('.ticket-arena'), { subtree: true, attributes: true, attributeFilter: ['aria-pressed'] });
    performance.clearMeasures('eventseat:seat-map-commit');
    const frame = () => new Promise(done => requestAnimationFrame(done));
    for (let trial = 0; trial < 12; trial++) {
      const start = performance.now();
      seat.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await frame();
      await frame();
      if (seat.getAttribute('aria-pressed') !== String(trial % 2 === 0)) return null;
      timing.push(performance.now() - start);
    }
    inspect(observer.takeRecords());
    observer.disconnect();
    const commits = performance.getEntriesByName('eventseat:seat-map-commit').map(entry => entry.duration);
    return { touched: Array.from(touched), timing, commits };
  })()`, true);
  assert.ok(measurements, 'Every keyboard toggle should update the selected seat');
  assert.deepEqual(measurements.touched, ['0-1']);
  if (process.env.INVENTORY_PROFILE === '1') assert.ok(measurements.commits.length >= 12, 'React profiler should observe all selection commits');
  const p95 = (values) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1]?.toFixed(2);
  t.diagnostic(`540 seats, 12 keyboard toggles, one distinct seat DOM node changed. Two-frame p95 ${p95(measurements.timing)} ms. React commit p95 ${p95(measurements.commits) ?? 'unavailable'} ms.`);

  const readsBeforeDelta = snapshotReads;
  revision = 1;
  seatStatuses.set('0-4', 'HELD');
  for (const response of streams.keys()) {
    delta(response, revision, [{ id: '0-4', status: 'HELD' }]);
    delta(response, revision, [{ id: '0-4', status: 'SOLD' }]);
  }
  const status = (id) => evaluate(`document.querySelector('[data-seat-id="${id}"]')?.dataset.status`);
  await until(async () => await status('0-4') === 'HELD', 'A contiguous delta did not update the seat');
  assert.equal(snapshotReads, readsBeforeDelta, 'A contiguous seat-only delta should avoid a snapshot');
  revision = 2;
  seatStatuses.set('0-5', 'SOLD');
  for (const response of streams.keys()) response.end();
  await until(async () => await status('0-5') === 'SOLD' && [...streams.values()].includes(2), 'Reconnect did not fetch and subscribe from the latest snapshot');
  const holdDisabled = () => evaluate("Array.from(document.querySelectorAll('.ticket-summary button')).find(el => el.textContent === 'Hold tickets')?.disabled");
  await evaluate("document.querySelector('[data-seat-id=\"0-1\"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
  await until(() => evaluate("document.querySelector('[data-seat-id=\"0-1\"]')?.getAttribute('aria-pressed') === 'true'"), 'Selection was lost after reconnect');
  assert.equal(await holdDisabled(), true, 'Booking must wait for the stream watermark');
  for (const [response, since] of streams) if (since === 2) ready(response);
  await until(async () => await holdDisabled() === false, 'Booking should resume after the stream watermark');

  await send('Page.navigate', { url: `${base}/checkout/${organizationId}/${reservation}` });
  const visible = (value) => evaluate(`document.body.innerText.includes(${JSON.stringify(value)})`);
  const click = (value) => evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find(el => el.textContent === ${JSON.stringify(value)});
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  await until(() => visible('Selected tickets'), 'Checkout did not load selected tickets through the runtime API');
  await evaluate(`(() => {
    const input = document.querySelector('#promo-code');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'EARLY');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until(() => click('Apply'), 'Promo apply did not become interactive');
  await until(() => visible('EARLY applied'), 'Promo preview did not render');
  await until(() => click('Pay securely'), 'Promo checkout did not become interactive');
  await until(() => visible('reached its usage limit'), 'Promo rejection did not ask the buyer to review the adjusted order');
  assert.equal(checkoutRequests.length, 1);
  await until(() => click('Pay securely'), 'Updated total could not be confirmed');
  await until(() => visible('Checkout could not be confirmed'), 'Unknown submission outcome did not prompt a retry');
  assert.equal(checkoutRequests.length, 2);
  assert.equal(await evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find(el => el.textContent === 'Pay securely');
    if (!button || button.disabled) return false;
    button.click(); button.click();
    return true;
  })()`), true);
  await until(() => evaluate(`document.querySelector('a[href="https://checkout.stripe.com/c/pay/fixture"]') !== null`), 'Hosted payment URL was not rendered');
  assert.equal(checkoutRequests.length, 3);
  assert.match(checkoutRequests[1].key, /^[a-f0-9-]{36}$/);
  assert.equal(checkoutRequests[2].key, checkoutRequests[1].key);
  pauseCheckoutPolling = true;
  await evaluate(`(() => { window.originalCheckoutClock = Date.now; Date.now = () => window.originalCheckoutClock() + 120000; })()`);
  await until(async () => await visible('Your hold expired') && !await evaluate(`Boolean(document.querySelector('a[href="https://checkout.stripe.com/c/pay/fixture"]'))`),
    'The browser kept the expired payment link actionable without a fresh status response');
  await evaluate('Date.now = window.originalCheckoutClock');
  pauseCheckoutPolling = false;
  checkoutState = 'EXPIRED';
  await until(() => visible('Your hold expired'), 'Checkout did not reflect the expired hold');
  assert.equal(await evaluate(`document.querySelector('a[href="https://checkout.stripe.com/c/pay/fixture"]')`), null);
  await send('Page.navigate', { url: `${base}/my-tickets` });
  try {
    await until(() => evaluate(`(() => { const img = document.querySelector('.ticket-paper img'); return !!img && img.complete && img.naturalWidth > 0; })()`),
      'The private wallet pass did not render a local QR PNG');
  } catch (error) {
    t.diagnostic(await evaluate(`JSON.stringify({ url: location.pathname, page: document.body.innerText.slice(0, 400),
      images: Array.from(document.images, img => ({ src: img.getAttribute('src'), complete: img.complete, width: img.naturalWidth })) })`));
    throw error;
  }
});
