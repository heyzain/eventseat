import { EventEmitter } from 'node:events';
import type { Pool } from 'pg';
import { createClient } from 'redis';

const channel = 'eventseat:inventory:';
const redisClient = (url: string) => createClient({
  url, disableOfflineQueue: true, socket: { connectTimeout: 1500, reconnectStrategy: false },
});

export function inventoryFanout(url: string) {
  const listeners = new EventEmitter();
  listeners.setMaxListeners(0);
  let client: ReturnType<typeof redisClient> | undefined;
  let connecting = false;
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  let subscriptions = 0;

  async function connect() {
    if (stopped || !subscriptions || connecting || client?.isReady) return;
    connecting = true;
    const attempt = redisClient(url);
    client = attempt;
    const reconnect = () => {
      if (client !== attempt) return;
      client = undefined;
      if (attempt.isOpen) attempt.destroy();
      clearTimeout(retry);
      if (!stopped && subscriptions) {
        retry = setTimeout(() => { void connect(); }, 1500 + Math.random() * 1000);
        retry.unref();
      }
    };
    attempt.on('error', reconnect);
    try {
      await attempt.connect();
      await attempt.pSubscribe(channel + '*', (_revision, topic) => listeners.emit(topic.slice(channel.length)));
      if (stopped && attempt.isOpen) attempt.destroy();
    } catch {
      reconnect();
    } finally {
      connecting = false;
    }
  }

  return {
    subscribe(event: string, wake: () => void) {
      subscriptions += 1;
      listeners.on(event, wake);
      void connect();
      return () => { subscriptions -= 1; listeners.off(event, wake); };
    },
    close() {
      stopped = true;
      clearTimeout(retry);
      if (client?.isOpen) client.destroy();
      listeners.removeAllListeners();
    },
  };
}

export async function publishInventoryOutbox(pool: Pool, redisUrl: string) {
  const client = redisClient(redisUrl);
  client.on('error', () => {});
  const timeout = setTimeout(() => { if (client.isOpen) client.destroy(); }, 3000);
  try {
    await client.connect();
    const { rows } = await pool.query<{ event_id: string; revision: number; lease_token: string }>(`WITH due AS (
      SELECT event_id,revision FROM inventory_outbox WHERE published_at IS NULL AND next_attempt_at<=clock_timestamp()
      AND (lease_until IS NULL OR lease_until<=clock_timestamp()) ORDER BY next_attempt_at,event_id,revision
      LIMIT 24 FOR UPDATE SKIP LOCKED
    ) UPDATE inventory_outbox o SET lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '10 seconds',
      attempts=attempts+1 FROM due WHERE o.event_id=due.event_id AND o.revision=due.revision
      RETURNING o.event_id,o.revision,o.lease_token`);
    for (const row of rows) {
      const args = [row.event_id, row.revision, row.lease_token];
      try {
        await client.publish(channel + row.event_id, String(row.revision));
        await pool.query(`UPDATE inventory_outbox SET published_at=clock_timestamp(),lease_token=NULL,lease_until=NULL
          WHERE event_id=$1 AND revision=$2 AND lease_token=$3`, args);
      } catch {
        await pool.query(`UPDATE inventory_outbox SET lease_token=NULL,lease_until=NULL,
          next_attempt_at=clock_timestamp()+least(300,2^least(attempts,8))*interval '1 second'
          WHERE event_id=$1 AND revision=$2 AND lease_token=$3`, args);
      }
    }
  } finally {
    clearTimeout(timeout);
    if (client.isOpen) client.destroy();
  }
}
