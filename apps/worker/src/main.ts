import { createHealthServer } from '../../../packages/core/src/health-server.ts';
import { serviceConfig } from '../../../packages/core/src/service-config.ts';
import { createDependencies } from '../../../packages/db/src/dependencies.ts';

const config = serviceConfig('worker', process.env);
const dependencies = createDependencies(config.databaseUrl, config.redisUrl);
const server = createHealthServer('worker', dependencies);

server.listen(config.port, config.host);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => { void dependencies.close(); });
  });
}
