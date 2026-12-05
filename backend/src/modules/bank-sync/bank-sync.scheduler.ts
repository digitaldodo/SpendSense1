import { Pool } from 'pg';
import { loadConfig } from '../../config/index.js';
import { PgBankSyncRepository } from './bank-sync.repository.js';
import { BankSyncService } from './bank-sync.service.js';
import { BankSyncPollingWorker } from './bank-sync.worker.js';
import { BankSimProvider } from './providers/banksim.provider.js';

/**
 * Standalone local development scheduler & polling worker entrypoint.
 * Run via: pnpm --filter @arth/backend sync:worker
 */
async function startScheduler(): Promise<void> {
  const config = loadConfig();
  const bankSyncCfg = config.bankSync;
  if (!bankSyncCfg?.enabled) {
    console.error('BankSync scheduler exiting: BANKSYNC_ENABLED must be set to true.');
    process.exit(1);
  }
  if (!bankSyncCfg.databaseUrl) {
    console.error('BankSync scheduler exiting: BANKSYNC_DATABASE_URL (or DATABASE_URL) is required.');
    process.exit(1);
  }

  const pool = new Pool({ connectionString: bankSyncCfg.databaseUrl });
  const repo = new PgBankSyncRepository(pool);
  const providers = [];

  if (
    bankSyncCfg.bankSimProviderEnabled &&
    bankSyncCfg.bankSimBaseUrl &&
    bankSyncCfg.bankSimClientId &&
    bankSyncCfg.bankSimClientSecret
  ) {
    providers.push(
      new BankSimProvider({
        baseUrl: bankSyncCfg.bankSimBaseUrl,
        clientId: bankSyncCfg.bankSimClientId,
        clientSecret: bankSyncCfg.bankSimClientSecret,
      }),
    );
  }

  const service = new BankSyncService(repo, bankSyncCfg, providers);
  const worker = new BankSyncPollingWorker(repo, service, {
    pollIntervalMs: Math.max(2000, bankSyncCfg.defaultPollIntervalSeconds * 1000),
  });

  worker.start();
  console.log(`BankSync autonomous polling worker "${worker.workerId}" started.`);

  const shutdown = async (signal: string) => {
    console.log(`BankSync worker received ${signal}; shutting down...`);
    await worker.stop();
    await pool.end();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

void startScheduler();
