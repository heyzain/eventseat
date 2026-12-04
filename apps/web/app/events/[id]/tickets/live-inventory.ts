'use client';

import { useEffect, useState } from 'react';
import { queryOptions, replaceEqualDeep, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InventorySnapshot, SeatStatus } from '../../../../../../packages/contracts/src/inventory';

const inventoryQuery = (event: string) => queryOptions({
  queryKey: ['seat-map', event],
  staleTime: 15000,
  structuralSharing: (previous, next) => {
    const current = previous as InventorySnapshot | undefined;
    const incoming = next as InventorySnapshot;
    return current && current.revision > incoming.revision ? current : replaceEqualDeep(previous, next);
  },
  queryFn: async ({ signal }) => {
    const response = await fetch(`/api/events/${event}/inventory`, { signal, cache: 'no-store' });
    if (!response.ok) throw new Error('inventory_unavailable');
    return response.json() as Promise<InventorySnapshot>;
  },
});

export function useLiveInventory(event: string, initialData: InventorySnapshot) {
  const client = useQueryClient();
  const query = useQuery({ ...inventoryQuery(event), initialData, refetchOnWindowFocus: false });
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const options = inventoryQuery(event);
    const key = options.queryKey;
    let closed = false;
    let stream: EventSource | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let flush: ReturnType<typeof setTimeout> | undefined;
    let cursor = client.getQueryData(key)?.revision ?? initialData.revision;
    let attempts = 0;
    let announced = false;
    let resyncing = false;

    function markReady() {
      if (!closed && !reconnect && announced && (client.getQueryData(key)?.revision ?? -1) >= cursor) {
        setConnected(true);
      }
    }

    async function snapshot() {
      await client.cancelQueries({ queryKey: key, exact: true });
      if (closed) return;
      return client.fetchQuery({ ...options, staleTime: 0, retry: false });
    }

    function retry() {
      if (closed || reconnect) return;
      stream?.close();
      stream = undefined;
      announced = false;
      resyncing = false;
      clearTimeout(flush);
      flush = undefined;
      setConnected(false);
      const delay = Math.min(8000, 400 * 2 ** Math.min(attempts++, 5)) + Math.random() * 300;
      reconnect = setTimeout(() => {
        reconnect = undefined;
        void snapshot().then((fresh) => { if (fresh && !closed) start(fresh.revision); }, retry);
      }, delay);
    }

    function start(revision: number) {
      cursor = revision;
      const source = new EventSource(`/api/events/${event}/inventory/stream?since=${cursor}`);
      stream = source;
      source.onerror = retry;
      source.addEventListener('reset', retry);
      function updateAvailability(message: MessageEvent) {
        if (closed || stream !== source || reconnect) return;
        try {
          const { revision, bookable } = JSON.parse(message.data);
          if (!Number.isInteger(revision) || typeof bookable !== 'boolean') { retry(); return; }
          client.setQueryData(key, (current) => current && current.revision === revision ? { ...current, bookable } : current);
          if (message.type === 'ready') {
            if (revision !== cursor) { retry(); return; }
            announced = true;
            attempts = 0;
            markReady();
          }
        } catch { retry(); }
      }
      source.addEventListener('ready', updateAvailability);
      source.addEventListener('availability', updateAvailability);
      source.addEventListener('inventory', (message) => {
        if (closed || source !== stream || reconnect) return;
        const next = Number(message.lastEventId);
        if (next <= cursor) return;
        if (!Number.isInteger(next) || next !== cursor + 1) { retry(); return; }
        cursor = next;
        try {
          const delta: { seats: { id: string; status: SeatStatus }[]; refresh: boolean } = JSON.parse(message.data);
          const cached = client.getQueryData(key);
          if (cached && cached.revision >= next) { markReady(); return; }
          if (!delta.refresh && cached?.revision === next - 1) {
            const changed = new Map(delta.seats.map(({ id, status }) => [id, status]));
            client.setQueryData(key, { ...cached, revision: next, seats: cached.seats.map((seat) => {
              const status = changed.get(seat.id);
              return status && status !== seat.status ? { ...seat, status } : seat;
            }) });
            markReady();
            return;
          }
          setConnected(false);
          function scheduleSnapshot() {
            if (flush || resyncing) return;
            flush = setTimeout(() => {
              flush = undefined;
              resyncing = true;
              void snapshot().then(() => {
                resyncing = false;
                if (closed || stream !== source) return;
                if ((client.getQueryData(key)?.revision ?? -1) < cursor) scheduleSnapshot();
                else markReady();
              }, retry);
            }, 250);
          }
          scheduleSnapshot();
        } catch { retry(); }
      });
    }

    start(cursor);
    return () => {
      closed = true;
      clearTimeout(reconnect);
      clearTimeout(flush);
      stream?.close();
      void client.cancelQueries({ queryKey: key, exact: true });
    };
  }, [client, event, initialData.revision]);

  return {
    inventory: query.data, connected,
    refresh: () => client.fetchQuery({ ...inventoryQuery(event), staleTime: 0, retry: false }),
  };
}
