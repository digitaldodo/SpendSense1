import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { withTransaction } from '../../database/pool.js';
import {
  ConflictError,
  InsufficientFundsError,
  NotFoundError,
  ValidationError,
} from '../../shared/errors.js';
import {
  addDaysIst,
  addMonthsIst,
  addWeeksIst,
  daysBetweenIst,
  daysInMonth,
  formatDbCalendarDate,
  parseCalendarDate,
  toIstDateString,
} from '../../shared/ist-date.js';
import {
  parseNonNegativePaise,
  parsePositivePaise,
  parseSignedPaiseFromDb,
  serializePaise,
} from '../../shared/money.js';
import type { BankAccountDTO, BankAccountService } from '../accounts/account.service.js';
import type { BankCustomerService, CustomerDTO } from '../customers/customer.service.js';
import type { BankLedgerService, BankTransactionDTO } from '../transactions/ledger.service.js';
import { emitDomainEventInTx } from '../webhooks/webhook.events.js';
import type { BankingOperationType } from '../transactions/ledger-core.js';
import { VirtualClockService, type ClockMode, type SimulationClockDTO } from './clock.service.js';
import {
  type ClassificationHint,
  FREQUENCY_MULTIPLIER,
  PERSONA_PROFILES,
  type PersonaType,
  type TransactionFrequency,
} from './personas.js';
import { SeededPrng } from './prng.js';
import {
  INDIAN_P2P_HANDLES,
  INDIAN_REALISTIC_MERCHANTS,
  SCENARIO_CATALOG,
  type ScenarioName,
} from './scenarios.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SimulationRunDTO {
  id: string;
  simulation_key: string;
  scenario_name: ScenarioName;
  persona_type: PersonaType;
  seed: string;
  start_business_date: string;
  last_processed_date: string | null;
  transaction_frequency: TransactionFrequency;
  customer_id: string;
  primary_account_id: string;
  secondary_account_id: string | null;
  status: 'ACTIVE' | 'PAUSED' | 'COMPLETED';
  created_at: string;
}

export interface SimulationEventDTO {
  id: string;
  simulation_run_id: string;
  scheduled_instruction_id: string | null;
  event_key: string;
  business_date: string;
  event_category: string;
  classification_hint: ClassificationHint;
  bank_transaction_id: string | null;
  related_bank_transaction_id: string | null;
  outcome_status: string;
  error_message: string | null;
  created_at: string;
}

export interface SeedPersonaInput {
  simulation_key?: string;
  persona_type: PersonaType;
  scenario_name?: ScenarioName;
  seed?: string;
  start_business_date?: string;
  transaction_frequency?: TransactionFrequency;
  opening_balance_paise?: string;
  create_secondary_account?: boolean;
  custom_name?: string;
}

function fmtDate(v: string | Date | null): string | null {
  if (v === null || v === undefined) return null;
  return formatDbCalendarDate(v);
}

function mapRunRow(row: Record<string, unknown>): SimulationRunDTO {
  return {
    id: String(row.id),
    simulation_key: String(row.simulation_key),
    scenario_name: String(row.scenario_name) as ScenarioName,
    persona_type: String(row.persona_type) as PersonaType,
    seed: String(row.seed),
    start_business_date: fmtDate(row.start_business_date as string | Date)!,
    last_processed_date: fmtDate(row.last_processed_date as string | Date | null),
    transaction_frequency: String(row.transaction_frequency) as TransactionFrequency,
    customer_id: String(row.customer_id),
    primary_account_id: String(row.primary_account_id),
    secondary_account_id: row.secondary_account_id ? String(row.secondary_account_id) : null,
    status: String(row.status) as SimulationRunDTO['status'],
    created_at: new Date(String(row.created_at)).toISOString(),
  };
}

function mapEventRow(row: Record<string, unknown>): SimulationEventDTO {
  return {
    id: String(row.id),
    simulation_run_id: String(row.simulation_run_id),
    scheduled_instruction_id: row.scheduled_instruction_id ? String(row.scheduled_instruction_id) : null,
    event_key: String(row.event_key),
    business_date: fmtDate(row.business_date as string | Date)!,
    event_category: String(row.event_category),
    classification_hint: String(row.classification_hint) as ClassificationHint,
    bank_transaction_id: row.bank_transaction_id ? String(row.bank_transaction_id) : null,
    related_bank_transaction_id: row.related_bank_transaction_id
      ? String(row.related_bank_transaction_id)
      : null,
    outcome_status: String(row.outcome_status),
    error_message: row.error_message ? String(row.error_message) : null,
    created_at: new Date(String(row.created_at)).toISOString(),
  };
}

function computeFirstScheduleDate(startDate: string, targetDayOfMonth: number, delayDays: number = 0): string {
  const [yStr, mStr] = startDate.split('-');
  const year = Number.parseInt(yStr, 10);
  const month1 = Number.parseInt(mStr, 10);
  const clamped = Math.min(targetDayOfMonth, daysInMonth(year, month1));
  const candidate = `${String(year).padStart(4, '0')}-${String(month1).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
  const baseDate = candidate >= startDate ? candidate : computeNextCycleDate(candidate, 'MONTHLY', targetDayOfMonth);
  return delayDays > 0 ? addDaysIst(baseDate, delayDays) : baseDate;
}

function computeNextCycleDate(
  currentDate: string,
  cadence: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY',
  dayOfMonth: number | null,
): string {
  if (cadence === 'DAILY') return addDaysIst(currentDate, 1);
  if (cadence === 'WEEKLY') return addWeeksIst(currentDate, 1);
  const months = cadence === 'QUARTERLY' ? 3 : 1;
  const shifted = addMonthsIst(currentDate, months);
  if (!dayOfMonth) return shifted;
  const [yStr, mStr] = shifted.split('-');
  const year = Number.parseInt(yStr, 10);
  const month1 = Number.parseInt(mStr, 10);
  const clamped = Math.min(dayOfMonth, daysInMonth(year, month1));
  return `${String(year).padStart(4, '0')}-${String(month1).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}

export class BankSimulationService {
  public readonly clockService: VirtualClockService;

  constructor(
    private readonly pool: Pool,
    private readonly customerService: BankCustomerService,
    private readonly accountService: BankAccountService,
    private readonly ledgerService: BankLedgerService,
    private readonly onEventsCommitted?: () => void,
  ) {
    this.clockService = new VirtualClockService(pool);
  }

  getCatalog() {
    return {
      personas: Object.values(PERSONA_PROFILES).map((p) => ({
        persona_type: p.personaType,
        label: p.label,
        synthetic_full_name: p.syntheticFullName,
        primary_product_type: p.primaryProductType,
        default_opening_balance_paise: serializePaise(p.defaultOpeningBalancePaise),
        monthly_income_paise: serializePaise(p.monthlyIncomePaise),
        irregular_income: p.irregularIncome,
        savings_rate_label: p.savingsRateLabel,
        commitments_count: p.commitments.length,
      })),
      scenarios: Object.values(SCENARIO_CATALOG).map((s) => ({
        name: s.name,
        description: s.description,
        default_persona: s.defaultPersona,
        default_days: s.defaultDays,
        default_frequency: s.defaultFrequency,
        requires_secondary_account: s.requiresSecondaryAccount,
      })),
    };
  }

  async seedPersona(input: SeedPersonaInput): Promise<{
    run: SimulationRunDTO;
    customer: CustomerDTO;
    primary_account: BankAccountDTO;
    secondary_account: BankAccountDTO | null;
    idempotent_replay: boolean;
  }> {
    const personaType = String(input.persona_type ?? '').trim().toUpperCase() as PersonaType;
    const persona = PERSONA_PROFILES[personaType];
    if (!persona) {
      throw new ValidationError(`Unsupported persona_type "${String(input.persona_type)}".`);
    }

    const scenarioName = (input.scenario_name ?? 'normal_monthly_salary_and_expenses') as ScenarioName;
    const scenario = SCENARIO_CATALOG[scenarioName];
    if (!scenario) {
      throw new ValidationError(`Unsupported scenario_name "${scenarioName}".`);
    }

    const seed = (input.seed || `banksim-${personaType.toLowerCase()}-v1`).trim();
    const frequency = (input.transaction_frequency ?? scenario.defaultFrequency) as TransactionFrequency;
    if (!FREQUENCY_MULTIPLIER[frequency]) {
      throw new ValidationError(`Invalid transaction_frequency "${frequency}".`);
    }

    const startDate =
      input.start_business_date !== undefined
        ? parseCalendarDate(input.start_business_date, 'start_business_date')
        : toIstDateString();

    const simKeyRaw =
      input.simulation_key?.trim() ||
      `simkey:${createHash('sha256')
        .update(`${scenarioName}|${personaType}|${seed}|${startDate}|${frequency}`)
        .digest('hex')
        .slice(0, 24)}`;

    // Idempotent resume if simulation_key already exists
    const existingRes = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.simulation_runs WHERE simulation_key = $1',
      [simKeyRaw],
    );
    if (existingRes.rowCount && existingRes.rows[0]) {
      const existing = mapRunRow(existingRes.rows[0]);
      if (
        existing.scenario_name !== scenarioName ||
        existing.persona_type !== personaType ||
        existing.seed !== seed ||
        existing.start_business_date !== startDate
      ) {
        throw new ConflictError(
          `simulation_key "${simKeyRaw}" already exists with a different scenario/seed/start_date.`,
          'IDEMPOTENCY_CONFLICT',
        );
      }
      const customer = await this.customerService.getCustomer(existing.customer_id);
      const primary = await this.accountService.getAccount(existing.primary_account_id);
      const secondary = existing.secondary_account_id
        ? await this.accountService.getAccount(existing.secondary_account_id)
        : null;
      return {
        run: existing,
        customer,
        primary_account: primary,
        secondary_account: secondary,
        idempotent_replay: true,
      };
    }

    const runId = uuidv7();
    const shortTag = createHash('sha256').update(runId).digest('hex').slice(0, 10).toUpperCase();

    const { customer } = await this.customerService.createCustomer({
      external_customer_ref: `SIM-${shortTag}`,
      full_name: (input.custom_name?.trim() || persona.syntheticFullName).slice(0, 120),
      email: `${persona.emailLocalPrefix}.${shortTag.toLowerCase()}@banksim.example`,
      mobile_masked: persona.mobileMasked,
      kyc_tier: 'FULL_SYNTHETIC',
      idempotency_key: `cust:${simKeyRaw}`,
    });

    const openingPaise =
      input.opening_balance_paise !== undefined
        ? parseNonNegativePaise(input.opening_balance_paise, 'opening_balance_paise')
        : scenario.overrideOpeningBalancePaise ?? persona.defaultOpeningBalancePaise;

    // Anchor opening funding strictly on day before startDate so statements over [startDate..]
    // begin with opening_balance_paise cleanly.
    const openingDate = addDaysIst(startDate, -1);

    const { account: primaryAccount } = await this.accountService.createAccount({
      customer_id: customer.id,
      product_type: persona.primaryProductType,
      opening_balance_paise: serializePaise(openingPaise),
      opened_business_date: openingDate,
      idempotency_key: `acc-primary:${simKeyRaw}`,
    });

    const needSecondary =
      input.create_secondary_account ??
      (scenario.requiresSecondaryAccount || persona.secondaryAccountOpeningPaise !== null);

    let secondaryAccount: BankAccountDTO | null = null;
    if (needSecondary) {
      const secType = persona.primaryProductType === 'SAVINGS' ? 'CURRENT' : 'SAVINGS';
      const secOpening = persona.secondaryAccountOpeningPaise ?? 1500000n;
      const sec = await this.accountService.createAccount({
        customer_id: customer.id,
        product_type: secType,
        opening_balance_paise: serializePaise(secOpening),
        opened_business_date: openingDate,
        idempotency_key: `acc-sec:${simKeyRaw}`,
      });
      secondaryAccount = sec.account;
    }

    await this.pool.query(
      `INSERT INTO public.simulation_runs (
         id, simulation_key, scenario_name, persona_type, seed, start_business_date,
         transaction_frequency, customer_id, primary_account_id, secondary_account_id, config_json
       ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11::jsonb)`,
      [
        runId,
        simKeyRaw,
        scenarioName,
        personaType,
        seed,
        startDate,
        frequency,
        customer.id,
        primaryAccount.id,
        secondaryAccount?.id ?? null,
        JSON.stringify({ opening_balance_paise: serializePaise(openingPaise) }),
      ],
    );

    // Seed persona recurring commitments cleanly as scheduled_instructions
    for (const template of persona.commitments) {
      if (template.operationType === 'INTERNAL_TRANSFER' && !secondaryAccount) {
        continue;
      }
      const isSalary = template.instructionType === 'SALARY_DISBURSEMENT';
      const delayDays = isSalary && scenario.salaryDelayDays ? scenario.salaryDelayDays : 0;
      const firstDueDate = computeFirstScheduleDate(startDate, template.dayOfMonth, delayDays);
      const activeUntil =
        isSalary && scenario.suspendSalaryAfterDays
          ? addDaysIst(startDate, scenario.suspendSalaryAfterDays)
          : null;

      await this.pool.query(
        `INSERT INTO public.scheduled_instructions (
           id, customer_id, source_account_id, destination_account_id,
           instruction_type, amount_paise, currency, cadence, next_execution_date,
           status, narration_template, simulation_run_id, operation_type,
           classification_hint, day_of_month, delay_days, active_until_date
         ) VALUES (
           $1, $2, $3, $4,
           $5, $6, 'INR', $7, $8::date,
           'ACTIVE', $9, $10, $11,
           $12, $13, $14, $15::date
         )`,
        [
          uuidv7(),
          customer.id,
          primaryAccount.id,
          template.operationType === 'INTERNAL_TRANSFER' ? secondaryAccount!.id : null,
          template.instructionType,
          serializePaise(template.amountPaise),
          template.cadence,
          firstDueDate,
          template.narration,
          runId,
          template.operationType,
          template.classificationHint,
          template.dayOfMonth,
          delayDays,
          activeUntil,
        ],
      );
    }

    const freshRun = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.simulation_runs WHERE id = $1',
      [runId],
    );

    return {
      run: mapRunRow(freshRun.rows[0]),
      customer,
      primary_account: primaryAccount,
      secondary_account: secondaryAccount,
      idempotent_replay: false,
    };
  }

  /**
   * Executes one deterministic simulated day: due recurring instructions + scenario/persona events.
   * Safe against repeated calls and worker restarts due to unique event_key + Ledger idempotency.
   */
  async processBusinessDate(businessDate: string): Promise<void> {
    await this.processDueScheduledInstructions(businessDate);

    const activeRuns = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM public.simulation_runs
       WHERE status = 'ACTIVE'
         AND start_business_date <= $1::date
         AND (last_processed_date IS NULL OR last_processed_date < $1::date)
       ORDER BY created_at ASC, id ASC`,
      [businessDate],
    );

    for (const rawRun of activeRuns.rows) {
      const run = mapRunRow(rawRun);
      await this.processRunDay(run, businessDate);
    }
  }

  private async hasEventKey(eventKey: string): Promise<boolean> {
    const res = await this.pool.query(
      'SELECT 1 FROM public.simulation_events WHERE event_key = $1',
      [eventKey],
    );
    return (res.rowCount ?? 0) > 0;
  }

  private async recordSimulationEvent(params: {
    runId: string;
    scheduledInstructionId?: string | null;
    eventKey: string;
    businessDate: string;
    category: string;
    classificationHint: ClassificationHint;
    bankTransactionId?: string | null;
    relatedBankTransactionId?: string | null;
    outcomeStatus: 'BOOKED' | 'PENDING' | 'FAILED' | 'REVERSED' | 'SKIPPED_INSUFFICIENT_FUNDS';
    errorMessage?: string | null;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO public.simulation_events (
         id, simulation_run_id, scheduled_instruction_id, event_key, business_date,
         event_category, classification_hint, bank_transaction_id, related_bank_transaction_id,
         outcome_status, error_message
       ) VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (event_key) DO NOTHING`,
      [
        uuidv7(),
        params.runId,
        params.scheduledInstructionId ?? null,
        params.eventKey,
        params.businessDate,
        params.category,
        params.classificationHint,
        params.bankTransactionId ?? null,
        params.relatedBankTransactionId ?? null,
        params.outcomeStatus,
        params.errorMessage ?? null,
      ],
    );
  }

  private async processDueScheduledInstructions(businessDate: string): Promise<void> {
    const dueRes = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM public.scheduled_instructions
       WHERE status = 'ACTIVE'
         AND simulation_run_id IS NOT NULL
         AND next_execution_date <= $1::date
       ORDER BY next_execution_date ASC, id ASC`,
      [businessDate],
    );

    for (const inst of dueRes.rows) {
      const instId = String(inst.id);
      const runId = String(inst.simulation_run_id);
      let dueDate = fmtDate(inst.next_execution_date as string | Date)!;
      const activeUntil = fmtDate(inst.active_until_date as string | Date | null);
      const cadence = String(inst.cadence) as 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY';
      const dayOfMonth = inst.day_of_month === null ? null : Number(inst.day_of_month);

      while (dueDate <= businessDate) {
        if (activeUntil && dueDate > activeUntil) {
          await this.pool.query(
            `UPDATE public.scheduled_instructions SET status = 'COMPLETED' WHERE id = $1`,
            [instId],
          );
          break;
        }

        const eventKey = `sched:${instId}:${dueDate}`;
        if (!(await this.hasEventKey(eventKey))) {
          const opType = String(inst.operation_type || 'NEFT_TRANSFER');
          const hint = (inst.classification_hint || 'CONSUMPTION_EXPENSE') as ClassificationHint;
          const amountStr = String(inst.amount_paise);
          const narration = String(inst.narration_template);
          const srcAccId = String(inst.source_account_id);
          const dstAccId = inst.destination_account_id ? String(inst.destination_account_id) : null;

          try {
            if (opType === 'INTERNAL_TRANSFER' && dstAccId) {
              const xfer = await this.ledgerService.transferInternal({
                source_account_id: srcAccId,
                destination_account_id: dstAccId,
                amount_paise: amountStr,
                narration,
                value_date: dueDate,
                idempotency_key: eventKey,
              });
              await this.recordSimulationEvent({
                runId,
                scheduledInstructionId: instId,
                eventKey,
                businessDate: dueDate,
                category: String(inst.instruction_type),
                classificationHint: 'INTERNAL_TRANSFER',
                bankTransactionId: xfer.debit_transaction.id,
                relatedBankTransactionId: xfer.credit_transaction.id,
                outcomeStatus: 'BOOKED',
              });
            } else {
              const posted = await this.ledgerService.postOperation({
                account_id: srcAccId,
                operation_type: opType as Exclude<BankingOperationType, 'OPENING_FUNDING'>,
                amount_paise: amountStr,
                narration,
                value_date: dueDate,
                idempotency_key: eventKey,
              });
              await this.recordSimulationEvent({
                runId,
                scheduledInstructionId: instId,
                eventKey,
                businessDate: dueDate,
                category: String(inst.instruction_type),
                classificationHint: hint,
                bankTransactionId: posted.transaction.id,
                outcomeStatus: 'BOOKED',
              });
            }
          } catch (err) {
            if (err instanceof InsufficientFundsError) {
              const failedAudit = await this.ledgerService.postOperation({
                account_id: srcAccId,
                operation_type:
                  opType === 'INTERNAL_TRANSFER'
                    ? 'NEFT_TRANSFER'
                    : (opType as Exclude<BankingOperationType, 'OPENING_FUNDING'>),
                amount_paise: amountStr,
                narration: `${narration} [FAILED INSUFFICIENT FUNDS]`.slice(0, 300),
                value_date: dueDate,
                initial_status: 'FAILED',
                failure_reason: err.message,
                idempotency_key: `${eventKey}:failed`,
              });
              await this.recordSimulationEvent({
                runId,
                scheduledInstructionId: instId,
                eventKey,
                businessDate: dueDate,
                category: String(inst.instruction_type),
                classificationHint: hint,
                bankTransactionId: failedAudit.transaction.id,
                outcomeStatus: 'SKIPPED_INSUFFICIENT_FUNDS',
                errorMessage: err.message,
              });
            } else {
              throw err;
            }
          }
        }

        const nextDate = computeNextCycleDate(dueDate, cadence, dayOfMonth);
        await this.pool.query(
          `UPDATE public.scheduled_instructions
           SET next_execution_date = $2::date,
               last_executed_at = now()
           WHERE id = $1`,
          [instId, nextDate],
        );
        dueDate = nextDate;
      }
    }
  }

  private async executeSafeOperation(params: {
    runId: string;
    eventKey: string;
    businessDate: string;
    accountId: string;
    operationType: Exclude<BankingOperationType, 'OPENING_FUNDING'>;
    amountPaise: bigint;
    narration: string;
    category: string;
    classificationHint: ClassificationHint;
    counterparty?: {
      display_name: string;
      counterparty_type: 'MERCHANT' | 'EMPLOYER' | 'UTILITY' | 'INDIVIDUAL' | 'BANK_SYSTEM' | 'SELF_INTERNAL';
      vpa_handle?: string | null;
      merchant_category?: string | null;
    };
    initialStatus?: 'BOOKED' | 'FAILED';
    failureReason?: string;
    recordInsufficientAsFailed?: boolean;
  }): Promise<BankTransactionDTO | null> {
    if (await this.hasEventKey(params.eventKey)) {
      return null;
    }

    try {
      const posted = await this.ledgerService.postOperation({
        account_id: params.accountId,
        operation_type: params.operationType,
        amount_paise: serializePaise(params.amountPaise),
        narration: params.narration,
        value_date: params.businessDate,
        initial_status: params.initialStatus ?? 'BOOKED',
        failure_reason: params.failureReason,
        counterparty: params.counterparty,
        idempotency_key: params.eventKey,
      });

      await this.recordSimulationEvent({
        runId: params.runId,
        eventKey: params.eventKey,
        businessDate: params.businessDate,
        category: params.category,
        classificationHint: params.classificationHint,
        bankTransactionId: posted.transaction.id,
        outcomeStatus: posted.transaction.status === 'FAILED' ? 'FAILED' : 'BOOKED',
        errorMessage: params.failureReason ?? null,
      });

      return posted.transaction;
    } catch (err) {
      if (err instanceof InsufficientFundsError) {
        let failedTxnId: string | null = null;
        if (params.recordInsufficientAsFailed) {
          const audit = await this.ledgerService.postOperation({
            account_id: params.accountId,
            operation_type: params.operationType,
            amount_paise: serializePaise(params.amountPaise),
            narration: `${params.narration} [INSUFFICIENT FUNDS]`.slice(0, 300),
            value_date: params.businessDate,
            initial_status: 'FAILED',
            failure_reason: err.message,
            idempotency_key: `${params.eventKey}:failed`,
          });
          failedTxnId = audit.transaction.id;
        }

        await this.recordSimulationEvent({
          runId: params.runId,
          eventKey: params.eventKey,
          businessDate: params.businessDate,
          category: params.category,
          classificationHint: params.classificationHint,
          bankTransactionId: failedTxnId,
          outcomeStatus: 'SKIPPED_INSUFFICIENT_FUNDS',
          errorMessage: err.message,
        });
        return null;
      }
      throw err;
    }
  }

  private async processRunDay(run: SimulationRunDTO, businessDate: string): Promise<void> {
    const persona = PERSONA_PROFILES[run.persona_type];
    const dayIndex = daysBetweenIst(run.start_business_date, businessDate);
    const rng = SeededPrng.fromSeed(
      `${run.seed}|${run.scenario_name}|${run.persona_type}|${businessDate}`,
    );
    const mult = FREQUENCY_MULTIPLIER[run.transaction_frequency];

    // 1. Scenario-specific deterministic triggers
    if (run.scenario_name === 'emergency_medical_expense' && dayIndex === 11) {
      await this.executeSafeOperation({
        runId: run.id,
        eventKey: `sim:${run.id}:${businessDate}:medical_emergency`,
        businessDate,
        accountId: run.primary_account_id,
        operationType: 'MERCHANT_PURCHASE',
        amountPaise: 4250000n,
        narration: 'POS/APOLLO_HOSPITALS_EMERGENCY',
        category: 'MEDICAL_EMERGENCY',
        classificationHint: 'CONSUMPTION_EXPENSE',
        recordInsufficientAsFailed: true,
      });
    }

    if (run.scenario_name === 'large_planned_purchase' && dayIndex === 24) {
      await this.executeSafeOperation({
        runId: run.id,
        eventKey: `sim:${run.id}:${businessDate}:planned_purchase`,
        businessDate,
        accountId: run.primary_account_id,
        operationType: 'MERCHANT_PURCHASE',
        amountPaise: 5499000n,
        narration: 'ECOM/CROMA_ELECTRONICS_PLANNED_BUY',
        category: 'PLANNED_PURCHASE',
        classificationHint: 'CONSUMPTION_EXPENSE',
        recordInsufficientAsFailed: true,
      });
    }

    if (run.scenario_name === 'refund_and_reversal') {
      if (dayIndex === 3) {
        await this.executeSafeOperation({
          runId: run.id,
          eventKey: `sim:${run.id}:${businessDate}:refund_orig`,
          businessDate,
          accountId: run.primary_account_id,
          operationType: 'MERCHANT_PURCHASE',
          amountPaise: 450000n,
          narration: 'ECOM/MYNTRA_ORDER_REFUNDABLE',
          category: 'UPI_MERCHANT',
          classificationHint: 'CONSUMPTION_EXPENSE',
        });
      }
      if (dayIndex === 5) {
        await this.executeSafeOperation({
          runId: run.id,
          eventKey: `sim:${run.id}:${businessDate}:refund_credit`,
          businessDate,
          accountId: run.primary_account_id,
          operationType: 'REFUND',
          amountPaise: 450000n,
          narration: 'REFUND/MYNTRA_ORDER_RETURN',
          category: 'REFUND',
          classificationHint: 'REVERSAL_OR_REFUND',
        });
      }
      if (dayIndex === 7) {
        const revTargetKey = `sim:${run.id}:${businessDate}:reversal_pair`;
        if (!(await this.hasEventKey(revTargetKey))) {
          const orig = await this.ledgerService.postOperation({
            account_id: run.primary_account_id,
            operation_type: 'MERCHANT_PURCHASE',
            amount_paise: '285000',
            narration: 'POS/MERCHANT_DUPLICATE_CAPTURE',
            value_date: businessDate,
            idempotency_key: `${revTargetKey}:orig`,
          });
          const rev = await this.ledgerService.reverseBookedTransaction(
            orig.transaction.id,
            'Automated duplicate settlement reversal',
            businessDate,
            `${revTargetKey}:rev`,
          );
          await this.recordSimulationEvent({
            runId: run.id,
            eventKey: revTargetKey,
            businessDate,
            category: 'REVERSAL',
            classificationHint: 'REVERSAL_OR_REFUND',
            bankTransactionId: orig.transaction.id,
            relatedBankTransactionId: rev.compensating_transactions[0]?.id ?? null,
            outcomeStatus: 'REVERSED',
          });
        }
      }
    }

    if (run.scenario_name === 'insufficient_balance') {
      if (dayIndex === 2) {
        await this.executeSafeOperation({
          runId: run.id,
          eventKey: `sim:${run.id}:${businessDate}:insuff_attempt`,
          businessDate,
          accountId: run.primary_account_id,
          operationType: 'NEFT_TRANSFER',
          amountPaise: 350000n,
          narration: 'NEFT/RENT_OVER_BALANCE_ATTEMPT',
          category: 'FAILED_PAYMENT',
          classificationHint: 'CONSUMPTION_EXPENSE',
          recordInsufficientAsFailed: true,
        });
      }
      if (dayIndex === 5) {
        await this.executeSafeOperation({
          runId: run.id,
          eventKey: `sim:${run.id}:${businessDate}:recovery_deposit`,
          businessDate,
          accountId: run.primary_account_id,
          operationType: 'DEPOSIT',
          amountPaise: 1000000n,
          narration: 'CASH DEPOSIT RECOVERY',
          category: 'FREELANCE_PAYOUT',
          classificationHint: 'INCOME_INFLOW',
        });
      }
    }

    if (
      (run.scenario_name === 'internal_transfer' || run.scenario_name === 'multiple_accounts') &&
      run.secondary_account_id &&
      (dayIndex === 10 || dayIndex === 20)
    ) {
      const eventKey = `sim:${run.id}:${businessDate}:internal_xfer_${dayIndex}`;
      if (!(await this.hasEventKey(eventKey))) {
        try {
          const xfer = await this.ledgerService.transferInternal({
            source_account_id: run.primary_account_id,
            destination_account_id: run.secondary_account_id,
            amount_paise: '500000',
            narration: 'INTERNAL TRANSFER BETWEEN ACCOUNTS',
            value_date: businessDate,
            idempotency_key: eventKey,
          });
          await this.recordSimulationEvent({
            runId: run.id,
            eventKey,
            businessDate,
            category: 'INTERNAL_TRANSFER',
            classificationHint: 'INTERNAL_TRANSFER',
            bankTransactionId: xfer.debit_transaction.id,
            relatedBankTransactionId: xfer.credit_transaction.id,
            outcomeStatus: 'BOOKED',
          });
        } catch (err) {
          if (!(err instanceof InsufficientFundsError)) throw err;
        }
      }
    }

    // 2. Freelancer milestone inflows (for irregular income profile)
    if (persona.irregularIncome && dayIndex % 13 === 4) {
      const payoutPaise = rng.paiseInRange(3500000n, 7500000n, 50000n);
      const targetAccountId =
        run.scenario_name === 'multiple_accounts' && run.secondary_account_id
          ? run.secondary_account_id
          : run.primary_account_id;
      await this.executeSafeOperation({
        runId: run.id,
        eventKey: `sim:${run.id}:${businessDate}:freelance_payout`,
        businessDate,
        accountId: targetAccountId,
        operationType: 'SALARY_CREDIT',
        amountPaise: payoutPaise,
        narration: 'NEFT/CR/INVOICE_MILESTONE_STUDIO_CLIENT',
        category: 'FREELANCE_PAYOUT',
        classificationHint: 'INCOME_INFLOW',
      });
    }

    // 3. Quarterly bank interest credit + periodic SMS/bank fee + occasional cashback
    if (dayIndex > 0 && dayIndex % 90 === 0) {
      const balRow = await this.accountService.getAccount(run.primary_account_id);
      const bal = parseSignedPaiseFromDb(balRow.ledger_balance_paise);
      const interestPaise = bal > 1000000n ? bal / 120n : 12500n;
      await this.executeSafeOperation({
        runId: run.id,
        eventKey: `sim:${run.id}:${businessDate}:quarterly_interest`,
        businessDate,
        accountId: run.primary_account_id,
        operationType: 'INTEREST_CREDIT',
        amountPaise: interestPaise,
        narration: 'QUARTERLY SAVINGS INTEREST CREDIT',
        category: 'INTEREST',
        classificationHint: 'BANK_FEE_OR_INTEREST',
      });
    }

    if (dayIndex % 30 === 28) {
      await this.executeSafeOperation({
        runId: run.id,
        eventKey: `sim:${run.id}:${businessDate}:monthly_bank_charge`,
        businessDate,
        accountId: run.primary_account_id,
        operationType: 'TRANSACTION_FEE',
        amountPaise: 1770n, // ₹17.70 SMS/service charge
        narration: 'BANK SMS ALERT & NEFT SERVICE CHARGE',
        category: 'BANK_CHARGE',
        classificationHint: 'BANK_FEE_OR_INTEREST',
      });
    }

    // 4. Deterministic daily Indian spending, P2P, ATM cash withdrawal, cashback & realistic failed attempt
    const merchantProbability = Math.min(0.95, persona.dailyUpiMerchantProbability * mult);
    const maxDailyTxns = run.transaction_frequency === 'HIGH' ? 2 : 1;

    for (let slot = 0; slot < maxDailyTxns; slot++) {
      if (rng.chance(merchantProbability)) {
        const tmpl = rng.pick(INDIAN_REALISTIC_MERCHANTS);
        const low =
          persona.minDailySpendPaise > tmpl.minPaise ? persona.minDailySpendPaise : tmpl.minPaise;
        const high =
          persona.maxDailySpendPaise < tmpl.maxPaise ? persona.maxDailySpendPaise : tmpl.maxPaise;
        const effectiveHigh = high < low ? low : high;
        const amountPaise = rng.paiseInRange(low, effectiveHigh, 100n);
        const narration = rng.pick(tmpl.narrations);

        await this.executeSafeOperation({
          runId: run.id,
          eventKey: `sim:${run.id}:${businessDate}:merchant_${slot}`,
          businessDate,
          accountId: run.primary_account_id,
          operationType: tmpl.operationType,
          amountPaise,
          narration,
          category: tmpl.category,
          classificationHint: tmpl.classificationHint,
          counterparty: {
            display_name: tmpl.counterpartyName,
            counterparty_type: 'MERCHANT',
            vpa_handle: tmpl.vpaHandle,
            merchant_category: tmpl.category,
          },
        });
      }
    }

    if (rng.chance(Math.min(0.45, persona.p2pProbability * mult))) {
      const peer = rng.pick(INDIAN_P2P_HANDLES);
      const isCredit = rng.chance(0.35);
      const amountPaise = rng.paiseInRange(15000n, 150000n, 5000n);
      await this.executeSafeOperation({
        runId: run.id,
        eventKey: `sim:${run.id}:${businessDate}:p2p`,
        businessDate,
        accountId: run.primary_account_id,
        operationType: isCredit ? 'UPI_CREDIT' : 'UPI_DEBIT',
        amountPaise,
        narration: `UPI/${isCredit ? 'CR' : 'DR'}/P2P_SPLIT/${peer.vpa}`,
        category: 'P2P_TRANSFER',
        classificationHint: 'P2P_TRANSFER',
        counterparty: {
          display_name: peer.name,
          counterparty_type: 'INDIVIDUAL',
          vpa_handle: peer.vpa,
        },
      });
    }

    // ATM Withdrawal (tagged ATM_CASH_WITHDRAWAL, NOT CONSUMPTION_EXPENSE)
    if (rng.chance(Math.min(0.25, persona.atmProbability * mult))) {
      const atmPaise = BigInt(rng.int(1, 4)) * 100000n; // ₹1,000..₹4,000
      await this.executeSafeOperation({
        runId: run.id,
        eventKey: `sim:${run.id}:${businessDate}:atm`,
        businessDate,
        accountId: run.primary_account_id,
        operationType: 'WITHDRAWAL',
        amountPaise: atmPaise,
        narration: 'ATM/CW/SBI_BENGALURU_ATM',
        category: 'ATM_WITHDRAWAL',
        classificationHint: 'ATM_CASH_WITHDRAWAL',
      });
    }

    // Cashback reward
    if (rng.chance(0.05)) {
      const cbPaise = rng.paiseInRange(1500n, 9500n, 500n);
      await this.executeSafeOperation({
        runId: run.id,
        eventKey: `sim:${run.id}:${businessDate}:cashback`,
        businessDate,
        accountId: run.primary_account_id,
        operationType: 'UPI_CREDIT',
        amountPaise: cbPaise,
        narration: 'UPI/CR/MERCHANT_REWARD_CASHBACK@okaxis',
        category: 'CASHBACK',
        classificationHint: 'REVERSAL_OR_REFUND',
      });
    }

    // Occasional UPI technical failure (zero ledger impact)
    if (rng.chance(0.03)) {
      await this.executeSafeOperation({
        runId: run.id,
        eventKey: `sim:${run.id}:${businessDate}:tech_fail`,
        businessDate,
        accountId: run.primary_account_id,
        operationType: 'UPI_DEBIT',
        amountPaise: 32000n,
        narration: 'UPI/DR/MERCHANT_TIMEOUT@ybl',
        category: 'FAILED_PAYMENT',
        classificationHint: 'CONSUMPTION_EXPENSE',
        initialStatus: 'FAILED',
        failureReason: 'NPCI beneficiary switch timeout (U30)',
      });
    }

    await this.pool.query(
      `UPDATE public.simulation_runs
       SET last_processed_date = $2::date,
           prng_step = prng_step + $3
       WHERE id = $1`,
      [run.id, businessDate, rng.steps],
    );

    const nextDay = addDaysIst(businessDate, 1);
    if (nextDay.slice(0, 7) !== businessDate.slice(0, 7)) {
      const monthStart = `${businessDate.slice(0, 7)}-01`;
      const targetAccounts = [run.primary_account_id];
      if (run.secondary_account_id) {
        targetAccounts.push(run.secondary_account_id);
      }
      await withTransaction(this.pool, async (client) => {
        for (const accId of targetAccounts) {
          await emitDomainEventInTx(client, {
            eventType: 'statement.available',
            accountId: accId,
            customerId: run.customer_id,
            valueDate: businessDate,
            metadata: {
              from_date: monthStart,
              to_date: businessDate,
              currency: 'INR',
              trigger: 'MONTH_END_SIMULATION',
              formats: ['json', 'csv'],
            },
          });
        }
      });
    }
  }

  async runScenario(input: {
    scenario_name: ScenarioName;
    persona_type?: PersonaType;
    seed?: string;
    simulation_key?: string;
    start_business_date?: string;
    days?: number;
    transaction_frequency?: TransactionFrequency;
    opening_balance_paise?: string;
    keep_active?: boolean;
  }): Promise<{
    run: SimulationRunDTO;
    clock: SimulationClockDTO;
    primary_account: BankAccountDTO;
    secondary_account: BankAccountDTO | null;
    days_executed: number;
    events_recorded: number;
  }> {
    const scenario = SCENARIO_CATALOG[input.scenario_name];
    if (!scenario) {
      throw new ValidationError(`Unsupported scenario_name "${String(input.scenario_name)}".`);
    }

    const startDate =
      input.start_business_date !== undefined
        ? parseCalendarDate(input.start_business_date, 'start_business_date')
        : '2026-12-01';
    const days = input.days ?? scenario.defaultDays;
    if (!Number.isInteger(days) || days < 1 || days > 400) {
      throw new ValidationError('days must be an integer between 1 and 400.');
    }

    const seeded = await this.seedPersona({
      simulation_key: input.simulation_key,
      persona_type: input.persona_type ?? scenario.defaultPersona,
      scenario_name: scenario.name,
      seed: input.seed ?? `${scenario.name}-default-seed`,
      start_business_date: startDate,
      transaction_frequency: input.transaction_frequency ?? scenario.defaultFrequency,
      opening_balance_paise: input.opening_balance_paise,
      create_secondary_account: scenario.requiresSecondaryAccount,
    });

    const targetEndDate = addDaysIst(startDate, days - 1);

    // Ensure clock begins at startDate - 1 on a clean scenario run unless already past targetEndDate.
    if (!seeded.idempotent_replay) {
      await this.clockService.setStartDate(addDaysIst(startDate, -1));
    }

    const clockState = await this.clockService.getClockState();
    let executedCount = 0;
    if (clockState.current_business_date < targetEndDate) {
      const adv = await this.clockService.advanceToDate(targetEndDate, async (d) => {
        await this.processBusinessDate(d);
      });
      executedCount = adv.advancedDates.length;
    }

    if (!input.keep_active) {
      await this.pool.query(
        `UPDATE public.simulation_runs SET status = 'COMPLETED' WHERE id = $1`,
        [seeded.run.id],
      );
      await this.pool.query(
        `UPDATE public.scheduled_instructions SET status = 'COMPLETED'
         WHERE simulation_run_id = $1 AND status = 'ACTIVE'`,
        [seeded.run.id],
      );
    }

    const evtCountRes = await this.pool.query<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM public.simulation_events WHERE simulation_run_id = $1',
      [seeded.run.id],
    );

    this.onEventsCommitted?.();

    return {
      run: await this.getRun(seeded.run.id),
      clock: await this.clockService.getClockState(),
      primary_account: await this.accountService.getAccount(seeded.primary_account.id),
      secondary_account: seeded.secondary_account
        ? await this.accountService.getAccount(seeded.secondary_account.id)
        : null,
      days_executed: executedCount,
      events_recorded: Number.parseInt(evtCountRes.rows[0].cnt, 10),
    };
  }

  async advanceClock(params: {
    days?: number;
    weeks?: number;
    months?: number;
    to_date?: string;
  }): Promise<{ clock: SimulationClockDTO; advanced_dates: string[] }> {
    const tick = async (d: string) => {
      await this.processBusinessDate(d);
    };

    if (params.to_date !== undefined) {
      const res = await this.clockService.advanceToDate(params.to_date, tick);
      this.onEventsCommitted?.();
      return { clock: res.clock, advanced_dates: res.advancedDates };
    }
    if (params.months !== undefined) {
      const res = await this.clockService.advanceByMonths(params.months, tick);
      this.onEventsCommitted?.();
      return { clock: res.clock, advanced_dates: res.advancedDates };
    }
    if (params.weeks !== undefined) {
      const res = await this.clockService.advanceByWeeks(params.weeks, tick);
      this.onEventsCommitted?.();
      return { clock: res.clock, advanced_dates: res.advancedDates };
    }
    const days = params.days ?? 1;
    const res = await this.clockService.advanceByDays(days, tick);
    this.onEventsCommitted?.();
    return { clock: res.clock, advanced_dates: res.advancedDates };
  }

  async triggerIndividualTransaction(input: {
    account_id: string;
    operation_type: Exclude<BankingOperationType, 'OPENING_FUNDING'>;
    amount_paise: string;
    narration?: string;
    initial_status?: 'BOOKED' | 'PENDING' | 'FAILED';
    failure_reason?: string;
    idempotency_key?: string;
  }): Promise<{ transaction: BankTransactionDTO; business_date: string }> {
    const clock = await this.clockService.getClockState();
    const res = await this.ledgerService.postOperation({
      account_id: input.account_id,
      operation_type: input.operation_type,
      amount_paise: parsePositivePaise(input.amount_paise, 'amount_paise').toString(),
      narration: input.narration,
      value_date: clock.current_business_date,
      initial_status: input.initial_status,
      failure_reason: input.failure_reason,
      idempotency_key: input.idempotency_key,
    });
    this.onEventsCommitted?.();
    return {
      transaction: res.transaction,
      business_date: clock.current_business_date,
    };
  }

  async getRun(runId: string): Promise<SimulationRunDTO> {
    if (!UUID_REGEX.test(runId)) {
      throw new ValidationError('runId must be a valid UUID.');
    }
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.simulation_runs WHERE id = $1',
      [runId],
    );
    if (res.rowCount === 0) {
      throw new NotFoundError(`Simulation run ${runId} not found.`);
    }
    return mapRunRow(res.rows[0]);
  }

  async listRunEvents(runId: string): Promise<SimulationEventDTO[]> {
    await this.getRun(runId);
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM public.simulation_events
       WHERE simulation_run_id = $1
       ORDER BY business_date ASC, created_at ASC`,
      [runId],
    );
    return res.rows.map(mapEventRow);
  }
}
