import { Pool } from 'pg';
import { createClient } from 'redis';

export function createDependencies(databaseUrl: string, redisUrl: string) {
  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 1500,
    query_timeout: 1500,
    max: 4,
  });
  pool.on('error', () => { process.stderr.write('Idle database connection failed.\n'); });

  return {
    pool,
    async database() {
      await pool.query('select 1');
    },
    async redis() {
      const client = createClient({
        url: redisUrl,
        socket: { connectTimeout: 1500, reconnectStrategy: false },
        disableOfflineQueue: true,
      });
      client.on('error', () => { process.stderr.write('Redis readiness connection failed.\n'); });
      const timeout = setTimeout(() => {
        if (client.isOpen) client.destroy();
      }, 2000);
      try {
        await client.connect();
        await client.ping();
      } finally {
        clearTimeout(timeout);
        if (client.isOpen) client.destroy();
      }
    },
    close: () => pool.end(),
  };
}
