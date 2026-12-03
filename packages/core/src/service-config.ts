export function serviceConfig(service: 'api' | 'worker', env: NodeJS.ProcessEnv) {
  const prefix = service === 'api' ? 'API' : 'WORKER';
  const databaseUrl = env[prefix + '_DATABASE_URL'];
  const redisUrl = env.REDIS_URL;
  if (!databaseUrl || !redisUrl) {
    throw new Error(prefix + '_DATABASE_URL and REDIS_URL are required');
  }

  const port = Number(env[prefix + '_PORT'] ?? (service === 'api' ? 3001 : 3002));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(prefix + '_PORT must be a valid TCP port');
  }

  return { databaseUrl, redisUrl, port, host: env[prefix + '_HOST'] ?? '127.0.0.1' };
}
