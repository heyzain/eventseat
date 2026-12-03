import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';

const targets = [
  ['web', process.env.WEB_SMOKE_URL ?? 'http://127.0.0.1:3000', '/healthz', 'ok'],
  ['api', process.env.API_SMOKE_URL ?? 'http://127.0.0.1:3001', '/readyz', 'ready'],
  ['worker', process.env.WORKER_SMOKE_URL ?? 'http://127.0.0.1:3002', '/readyz', 'ready'],
];

await Promise.all(targets.map(async ([service, base, path, expected]) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(3000) });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.service, service);
      assert.equal(result.status, expected);
      console.log(service + ': ' + expected);
      return;
    } catch (error) {
      if (attempt === 19) throw new Error(service + ' smoke check failed', { cause: error });
      await setTimeout(500);
    }
  }
}));
