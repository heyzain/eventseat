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

test('discovery keyboard access, responsive layout, and newest filter wins', { timeout: 65000 }, async (t) => {
  const chrome = process.env.BROWSER_EXECUTABLE;
  assert.ok(chrome, 'Set BROWSER_EXECUTABLE to Chromium or Chrome');
  let olderRequested = false;
  const mock = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const q = url.searchParams.get('q');
    if (q === 'Older') {
      olderRequested = true;
      await delay(1200);
    }
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/api/organizations') {
      response.end(JSON.stringify({ items: [{ id: 'f138e091-9545-4fa9-9b13-4d72cd4f036c',
        name: 'Example Organization', verified_status: 'APPROVED', member_role: 'OWNER' }] }));
      return;
    }
    if (url.pathname.startsWith('/api/organizations/')) {
      response.end(JSON.stringify({ items: [] }));
      return;
    }
    const items = [{
      id: 'f138e091-9545-4fa9-9b13-4d72cd4f036c', title: q ? q + ' concert' : 'Opening concert',
      category: 'Live Music', venue: 'Arts Hall', city: 'Lahore', timezone: 'Asia/Karachi',
      startsAt: '2027-05-01T18:00:00Z', endsAt: '2027-05-01T21:00:00Z', currency: 'PKR',
      status: 'ON_SALE', priceMinor: 50000, maxPriceMinor: 100000,
    }];
    response.setHeader('Content-Type', 'application/json');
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
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true });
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
    input.value = ${JSON.stringify(value)};
    input.form.requestSubmit();
  })()`);
  await apply('Older');
  await until(async () => olderRequested, 'The slow search never reached the server');
  await apply('Newer');
  await until(() => evaluate("location.search.includes('Newer') && document.querySelector('h3')?.textContent === 'Newer concert'"), 'The newest search was not shown');
  await delay(1400);
  assert.equal(await evaluate("document.querySelector('h3')?.textContent"), 'Newer concert');

  await send('Network.setCookie', { name: 'eventseat_session', value: 'synthetic-e2e', url: base });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: base + '/organizer' });
  await until(() => evaluate("document.querySelector('h1')?.textContent === 'Organizer workspace' && document.querySelector('input[name=name]')"), 'Organizer form was not rendered');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  assert.equal(await evaluate("Array.from(document.querySelectorAll('.organizer-panel input,.organizer-panel select')).every((input) => input.labels.length > 0)"), true);
});
