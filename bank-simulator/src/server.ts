import { buildApp } from './app.js';
import { loadConfig } from './config/index.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function start(): Promise<void> {
  const config = loadConfig();
  const app = await buildApp({ config });

  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`BankSim received ${signal}; shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      console.error(`BankSim graceful shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms; forcing exit.`);
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    try {
      await app.close();
      clearTimeout(forceTimer);
      console.log('BankSim closed cleanly.');
      process.exit(0);
    } catch (err) {
      clearTimeout(forceTimer);
      console.error('Error during BankSim graceful shutdown:', err);
      process.exit(1);
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    const address = await app.listen({
      port: config.port,
      host: config.host,
    });
    console.log(`BankSim service listening on ${address}`);
  } catch (err) {
    console.error('Fatal error starting BankSim service:', err);
    process.exit(1);
  }
}

void start();
