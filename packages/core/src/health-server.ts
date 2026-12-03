import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { checkReadiness } from './readiness.ts';

interface Probes {
  database(): Promise<void>;
  redis(): Promise<void>;
}

export function createHealthServer(service: 'api' | 'worker', probes: Probes): Server {
  let pending: ReturnType<typeof checkReadiness> | undefined;

  return createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'GET' || !['/healthz', '/readyz'].includes(request.url ?? '')) {
      response.writeHead(404).end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    if (request.url === '/healthz') {
      response.end(JSON.stringify({ service, status: 'ok' }));
      return;
    }
    pending ??= checkReadiness(probes.database, probes.redis).finally(() => { pending = undefined; });
    const status = await pending;
    response.writeHead(status.status === 'ready' ? 200 : 503)
      .end(JSON.stringify({ service, ...status }));
  });
}
