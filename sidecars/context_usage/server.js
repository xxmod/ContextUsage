import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContextUsageServer } from './src/server.js';

const __filename = fileURLToPath(import.meta.url);

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMain) {
  const instance = createContextUsageServer();
  instance
    .start()
    .then(({ host, port, dataPort }) => {
      if (dataPort && dataPort !== port) {
        console.log(
          `[agy-context-usage] Sidecar listening on http://${host}:${port} (data port: http://${host}:${dataPort})`
        );
      } else {
        console.log(`[agy-context-usage] Sidecar listening on http://${host}:${port}`);
      }
    })
    .catch((err) => {
      console.error('[agy-context-usage] Fatal startup error:', err);
      process.exitCode = 1;
    });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    instance.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
