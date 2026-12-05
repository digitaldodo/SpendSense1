import Fastify, { FastifyInstance } from 'fastify';
import { AppConfig, loadConfig } from './config/index.js';
import { registerCors } from './plugins/cors.js';
import { registerAuth, TokenVerifier } from './plugins/auth.js';
import { healthRoutes, root } from './modules/health/health.routes.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { transactionRoutes } from './modules/transactions/transaction.routes.js';
import type { ITransactionService } from './modules/transactions/transaction.service.js';
import { categoryRoutes } from './modules/categories/category.routes.js';
import type { ICategoryService } from './modules/categories/category.service.js';
import { peopleRoutes } from './modules/people/people.routes.js';
import type { IPeopleService } from './modules/people/people.service.js';
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js';
import type { IDashboardService } from './modules/dashboard/dashboard.service.js';
import { balanceRoutes } from './modules/balances/balance.routes.js';
import type { IBalanceService } from './modules/balances/balance.service.js';
import { documentsRoutes } from './modules/documents/documents.routes.js';
import type { IDocumentsService } from './modules/documents/documents.service.js';
import { adminRoutes, type AdminRoutesOptions } from './modules/admin/admin.routes.js';
import { merchantRulesRoutes } from './modules/merchant-rules/merchant-rules.routes.js';
import type { IMerchantRulesService } from './modules/merchant-rules/merchant-rules.service.js';
import { financialAccountsRoutes } from './modules/financial-imports/financial-accounts.routes.js';
import { bankSyncRoutes } from './modules/bank-sync/bank-sync.routes.js';
import type { BankSyncService } from './modules/bank-sync/bank-sync.service.js';
import type { BankSyncPollingWorker } from './modules/bank-sync/bank-sync.worker.js';

/**
 * Fastify application factory function.
 * Enables clean dependency injection, isolation, and standalone test runs.
 */
export async function buildApp(
  customConfig?: Partial<AppConfig>,
  customVerifier?: TokenVerifier,
  customTransactionService?: ITransactionService,
  customCategoryService?: ICategoryService,
  customPeopleService?: IPeopleService,
  customDashboardService?: IDashboardService,
  customBalanceService?: IBalanceService,
  customDocumentsService?: IDocumentsService,
  customAdminOptions?: Partial<AdminRoutesOptions>,
  customMerchantRulesService?: IMerchantRulesService,
  customBankSync?: { service?: BankSyncService; worker?: BankSyncPollingWorker },
): Promise<FastifyInstance> {
  const defaults = loadConfig();
  const config: AppConfig = {
    ...defaults,
    ...customConfig,
    bankSync: {
      ...(defaults.bankSync!),
      ...(customConfig?.bankSync ?? {}),
    },
  };

  const app = Fastify({
    logger: config.env !== 'test',
  });

  // Register shared infrastructure plugins
  await registerCors(app, config);
  await registerAuth(app, config, customVerifier);

  // Register domain modules
  await app.register(root, { config });
  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(transactionRoutes, {
    config,
    service: customTransactionService,
  });
  await app.register(categoryRoutes, {
    config,
    service: customCategoryService,
  });
  await app.register(peopleRoutes, {
    config,
    service: customPeopleService,
  });
  await app.register(dashboardRoutes, {
    config,
    service: customDashboardService,
  });
  await app.register(balanceRoutes, {
    config,
    service: customBalanceService,
  });
  await app.register(documentsRoutes, {
    config,
    service: customDocumentsService,
  });
  await app.register(adminRoutes, {
    config,
    ...customAdminOptions,
  });
  await app.register(merchantRulesRoutes, {
    config,
    service: customMerchantRulesService,
  });
  await app.register(financialAccountsRoutes, { config });
  await app.register(bankSyncRoutes, {
    config,
    service: customBankSync?.service,
    worker: customBankSync?.worker,
  });
  return app;
}
