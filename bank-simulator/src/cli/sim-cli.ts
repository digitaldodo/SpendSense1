import { loadConfig } from '../config/index.js';
import { runMigrations } from '../database/migrate.js';
import { createDatabasePool } from '../database/pool.js';
import { BankAccountService } from '../modules/accounts/account.service.js';
import { BankCustomerService } from '../modules/customers/customer.service.js';
import { BankSimulationService } from '../modules/simulation/simulation.service.js';
import type { PersonaType, TransactionFrequency } from '../modules/simulation/personas.js';
import type { ScenarioName } from '../modules/simulation/scenarios.js';
import { BankLedgerService } from '../modules/transactions/ledger.service.js';

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.env === 'production') {
    throw new Error('Simulator CLI is strictly disabled when NODE_ENV=production.');
  }
  if (!config.databaseUrl) {
    throw new Error('BANKSIM_DATABASE_URL must be configured to run the BankSim simulator CLI.');
  }

  const args = process.argv.slice(2).filter((a) => a !== '--');
  const command = args[0] || 'catalog';

  const pool = createDatabasePool(config.databaseUrl);
  try {
    await runMigrations(pool);
    const customers = new BankCustomerService(pool);
    const accounts = new BankAccountService(pool);
    const ledger = new BankLedgerService(pool);
    const sim = new BankSimulationService(pool, customers, accounts, ledger);

    if (command === 'catalog') {
      console.log(JSON.stringify(sim.getCatalog(), null, 2));
      return;
    }

    if (command === 'scenario') {
      const scenarioName = (getArg(args, '--name') || 'normal_monthly_salary_and_expenses') as ScenarioName;
      const persona = getArg(args, '--persona') as PersonaType | undefined;
      const seed = getArg(args, '--seed');
      const startDate = getArg(args, '--start-date') || '2026-12-01';
      const daysRaw = getArg(args, '--days');
      const frequency = getArg(args, '--frequency') as TransactionFrequency | undefined;

      const out = await sim.runScenario({
        scenario_name: scenarioName,
        persona_type: persona,
        seed,
        start_business_date: startDate,
        days: daysRaw ? Number.parseInt(daysRaw, 10) : undefined,
        transaction_frequency: frequency,
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    if (command === 'advance') {
      const daysRaw = getArg(args, '--days');
      const weeksRaw = getArg(args, '--weeks');
      const monthsRaw = getArg(args, '--months');
      const toDate = getArg(args, '--to-date');
      const out = await sim.advanceClock({
        days: daysRaw ? Number.parseInt(daysRaw, 10) : undefined,
        weeks: weeksRaw ? Number.parseInt(weeksRaw, 10) : undefined,
        months: monthsRaw ? Number.parseInt(monthsRaw, 10) : undefined,
        to_date: toDate,
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    throw new Error(`Unknown simulator CLI command "${command}". Supported: catalog, scenario, advance.`);
  } finally {
    await pool.end();
  }
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
