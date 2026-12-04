import type { IncomingMessage, ServerResponse } from 'node:http';
import { AccessError } from '../../../../packages/core/src/identity/credentials.ts';
import type { inventoryReadStore } from '../../../../packages/db/src/inventory-read.ts';
import type { inventoryFanout } from '../../../../packages/db/src/inventory-fanout.ts';

export function inventoryStream(store: ReturnType<typeof inventoryReadStore>, fanout: ReturnType<typeof inventoryFanout>) {
  const clients = new Set<ServerResponse>();
  return {
    snapshot: store.snapshot,
    close() { for (const client of clients) client.end(); },
    async open(event: string, request: IncomingMessage, response: ServerResponse) {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const since = request.headers['last-event-id'] ?? url.searchParams.get('since') ?? '0';
      if (typeof since !== 'string' || !/^\d{1,10}$/.test(since) || Number(since) > 2147483647) {
        throw new AccessError(400, 'invalid_inventory_cursor');
      }
      if (clients.size >= 64) throw new AccessError(503, 'inventory_stream_busy');
      clients.add(response);
      let cursor = Number(since);
      let closed = false;
      let busy = true;
      let queued = false;
      let available: boolean | undefined;
      let timer: NodeJS.Timeout | undefined;
      let lifetime: NodeJS.Timeout | undefined;
      const write = (frame: string) => {
        if (!closed && !response.write(frame)) response.destroy();
      };
      function publish(batch: Awaited<ReturnType<typeof store.updates>>) {
        if (batch.reset) {
          write(`id: ${batch.revision}\nevent: reset\ndata: {}\n\n`);
          response.end();
          return;
        }
        for (const { revision, payload } of batch.items) {
          write(`id: ${revision}\nevent: inventory\ndata: ${JSON.stringify(payload)}\n\n`);
          cursor = revision;
        }
        if (available !== batch.available) {
          available = batch.available;
          write(`event: availability\ndata: ${JSON.stringify({ revision: batch.revision, bookable: available })}\n\n`);
        }
      }
      function wake() {
        if (closed) return;
        if (busy) { queued = true; return; }
        busy = true;
        void store.updates(event, cursor).then(publish, () => response.end()).finally(() => {
          busy = false;
          if (queued) { queued = false; wake(); }
        });
      }
      const unsubscribe = fanout.subscribe(event, wake);
      function cleanup() {
        if (closed) return;
        closed = true;
        clients.delete(response);
        clearInterval(timer);
        clearTimeout(lifetime);
        unsubscribe();
      }
      response.once('close', cleanup);
      try {
        const batch = await store.updates(event, cursor);
        if (closed) return;
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
        write('retry: 1500\n: connected\n\n');
        publish(batch);
        if (response.writableEnded) return;
        write(`event: ready\ndata: ${JSON.stringify({ revision: batch.revision, bookable: batch.available })}\n\n`);
        busy = false;
        if (queued) { queued = false; wake(); }
        timer = setInterval(() => {
          write(': heartbeat\n\n');
          wake();
        }, 3000);
        lifetime = setTimeout(() => response.end(), 2 * 60_000);
        timer.unref();
        lifetime.unref();
      } catch (error) {
        cleanup();
        throw error;
      }
    },
  };
}
