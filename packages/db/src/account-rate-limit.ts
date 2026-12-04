import { createClient } from 'redis';
import { AccessError, tokenHash } from '../../core/src/identity/credentials.ts';

const counter = "local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return n";

export async function limitAccountRequest(url: string, operation: string, address: string, email = '') {
  const client = createClient({ url, socket: { connectTimeout: 1500, reconnectStrategy: false }, disableOfflineQueue: true });
  client.on('error', () => {});
  const timeout = setTimeout(() => { if (client.isOpen) client.destroy(); }, 2000);
  try {
    await client.connect();
    if (operation === 'reserve-inventory') {
      const count = await client.eval(counter, {
        keys: ['eventseat:inventory:buyer:' + tokenHash(email)], arguments: ['60'],
      });
      if (Number(count) > 12) throw new AccessError(429, 'reservation_rate_limited');
      return;
    }
    const keys = ['address:' + address];
    if (email) keys.push('account:' + email);
    const counts = await Promise.all(keys.map((key) => client.eval(counter, {
      keys: ['eventseat:auth:' + operation + ':' + tokenHash(key)], arguments: ['900'],
    })));
    if (Number(counts[0]) > 40 || Number(counts[1] ?? 0) > 8) throw new AccessError(429, 'rate_limited');
  } catch (error) {
    if (error instanceof AccessError) throw error;
    throw new AccessError(503, 'try_again');
  } finally {
    clearTimeout(timeout);
    if (client.isOpen) client.destroy();
  }
}
