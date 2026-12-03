import type { Readiness } from '../../contracts/src/health.ts';

type Probe = () => Promise<void>;

export async function checkReadiness(database: Probe, redis: Probe): Promise<Readiness> {
  const [databaseResult, redisResult] = await Promise.allSettled([
    Promise.resolve().then(database),
    Promise.resolve().then(redis),
  ]);
  const databaseReady = databaseResult.status === 'fulfilled';
  const redisReady = redisResult.status === 'fulfilled';

  return {
    status: databaseReady && redisReady ? 'ready' : 'unavailable',
    database: databaseReady ? 'ok' : 'unavailable',
    redis: redisReady ? 'ok' : 'unavailable',
  };
}
