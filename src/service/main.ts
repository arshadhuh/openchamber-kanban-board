import { createServiceHost } from '@openchamber/sdk';

import { KanbanService } from './app.ts';
import { createHttpServer } from './http.ts';
import { StateStore } from './store.ts';

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
const dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR ?? '';

if (!Number.isInteger(port) || port <= 0 || port > 65535 || !token || !dataDir) {
  console.error('OPENCHAMBER_SERVICE_PORT, OPENCHAMBER_SERVICE_TOKEN and OPENCHAMBER_SERVICE_DATA_DIR are required.');
  process.exit(1);
}

const host = createServiceHost({ env: process.env });
const store = new StateStore(dataDir);
const service = new KanbanService({ store, host });

await service.init();

const server = createHttpServer({ service, token });

await new Promise<void>((resolve, reject) => {
  const onError = (error: Error) => reject(error);
  server.once('error', onError);
  server.listen(port, '127.0.0.1', () => {
    server.removeListener('error', onError);
    resolve();
  });
});

// The host polls /health; once listening, restore marks from saved cards and
// reconcile linked sessions once. There are no timers after this point.
service.afterListen();

const shutdown = (): void => {
  server.close(() => process.exit(0));
  server.closeAllConnections?.();
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

console.log(`Kanban Board service listening on 127.0.0.1:${port}`);
