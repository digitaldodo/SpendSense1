import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { runMigrations } from '../src/database/migrate.js';
import { createDatabasePool } from '../src/database/pool.js';

const dbUrl = process.env.BANKSIM_DATABASE_URL?.trim();
const requireDb = process.env.BANKSIM_REQUIRE_DB === '1';

if (!dbUrl && requireDb) {
  throw new Error('BANKSIM_REQUIRE_DB=1 was set, but BANKSIM_DATABASE_URL is missing.');
}

describe(
  'BankSim PostgreSQL Core Banking Integration Tests',
  { skip: !dbUrl ? 'BANKSIM_DATABASE_URL not set; skipping live PostgreSQL suite' : false },
  () => {
    let pool: Pool;
    let app: FastifyInstance;

    before(async () => {
      const config = loadConfig({
        NODE_ENV: 'test',
        PORT: '3003',
        BANKSIM_DATABASE_URL: dbUrl,
      });

      pool = createDatabasePool(dbUrl!);
      await runMigrations(pool);
      app = await buildApp({ config, pool });
    });

    after(async () => {
      if (app) {
        await app.close();
      }
    });

    async function createCustomerAndAccount(opts: {
      refSuffix: string;
      productType?: 'SAVINGS' | 'CURRENT';
      openingBalancePaise?: string;
      overdraftLimitPaise?: string;
      openedDate?: string;
    }) {
      const custRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/customers',
        payload: {
          external_customer_ref: `SIM-CUST-${opts.refSuffix}`,
          full_name: `Synthetic User ${opts.refSuffix}`,
          email: `sim.${opts.refSuffix.toLowerCase()}@banksim.example`,
          mobile_masked: 'XXXXXX9012',
        },
      });
      assert.equal(custRes.statusCode, 201, custRes.body);
      const { customer } = JSON.parse(custRes.body) as { customer: { id: string } };

      const accRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/accounts',
        payload: {
          customer_id: customer.id,
          product_type: opts.productType ?? 'SAVINGS',
          opening_balance_paise: opts.openingBalancePaise ?? '0',
          overdraft_limit_paise: opts.overdraftLimitPaise ?? '0',
          opened_business_date: opts.openedDate ?? '2026-12-01',
        },
      });
      assert.equal(accRes.statusCode, 201, accRes.body);
      const { account } = JSON.parse(accRes.body) as {
        account: { id: string; account_number_masked: string };
      };
      return { customer, account };
    }

    async function assertLedgerReconciled(accountId: string, expectedPaise: string) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/banksim/v1/accounts/${accountId}/balance`,
      });
      assert.equal(res.statusCode, 200);
      const { balance } = JSON.parse(res.body) as {
        balance: {
          ledger_balance_paise: string;
          journal_reconciled_paise: string;
          reconciled: boolean;
        };
      };
      assert.equal(balance.reconciled, true);
      assert.equal(balance.ledger_balance_paise, expectedPaise);
      assert.equal(balance.journal_reconciled_paise, expectedPaise);
    }

    test('GET /ready succeeds with 200 OK against live PostgreSQL', async () => {
      const res = await app.inject({ method: 'GET', url: '/ready' });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.ready, true);
      assert.equal(body.checks.database.status, 'ok');
    });

    test('supports exact BIGINT paise > MAX_SAFE_INTEGER and preserves product isolation', async () => {
      const { customer, account } = await createCustomerAndAccount({
        refSuffix: `BIG-${Date.now()}`,
        productType: 'SAVINGS',
        openingBalancePaise: '9007199254740993',
      });

      assert.match(account.account_number_masked, /^XXXX\d{4}$/);
      assert.equal((account as Record<string, unknown>).account_number, undefined);
      await assertLedgerReconciled(account.id, '9007199254740993');

      // Future non-deposit products are structurally accommodated yet blocked from deposit opening logic.
      const ccRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/accounts',
        payload: {
          customer_id: customer.id,
          product_type: 'CREDIT_CARD',
        },
      });
      assert.equal(ccRes.statusCode, 422);
      assert.equal(JSON.parse(ccRes.body).error, 'UNSUPPORTED_PRODUCT_OPERATION');
    });

    test('executes all deposit/credit/debit/UPI/NEFT/IMPS/merchant/salary/refund/fee/interest operations with balanced journal entries', async () => {
      const { account: savings } = await createCustomerAndAccount({
        refSuffix: `OPS-${Date.now()}`,
        productType: 'SAVINGS',
        openingBalancePaise: '100000', // ₹1,000.00
        openedDate: '2026-11-30',
      });

      // Other customer's isolated account should never be touched
      const { account: otherAcc } = await createCustomerAndAccount({
        refSuffix: `ISO-${Date.now()}`,
        productType: 'SAVINGS',
        openingBalancePaise: '50000',
      });

      const ops: Array<{ op: string; amt: string; narration: string; date: string }> = [
        { op: 'SALARY_CREDIT', amt: '5000000', narration: 'ACME INDIA PAYROLL DEC', date: '2026-12-01' },
        { op: 'DEPOSIT', amt: '25000', narration: 'CASH DEPOSIT SELF', date: '2026-12-01' },
        { op: 'WITHDRAWAL', amt: '10000', narration: 'ATM CASH WDL', date: '2026-12-02' },
        { op: 'UPI_DEBIT', amt: '45050', narration: 'UPI/DR/SWIGGY@axisbank', date: '2026-12-02' },
        { op: 'UPI_CREDIT', amt: '20000', narration: 'UPI/CR/FRIEND@okicici', date: '2026-12-02' },
        { op: 'NEFT_TRANSFER', amt: '150000', narration: 'NEFT/RENT LANDLORD', date: '2026-12-03' },
        { op: 'IMPS_TRANSFER', amt: '30000', narration: 'IMPS/UTILITY PAY', date: '2026-12-03' },
        { op: 'MERCHANT_PURCHASE', amt: '129900', narration: 'POS/BIGBASKET', date: '2026-12-04' },
        { op: 'REFUND', amt: '15000', narration: 'REFUND/BIGBASKET', date: '2026-12-04' },
        { op: 'TRANSACTION_FEE', amt: '590', narration: 'IMPS FEE + GST', date: '2026-12-04' },
        { op: 'INTEREST_CREDIT', amt: '3420', narration: 'Q3 SAVINGS INTEREST', date: '2026-12-05' },
      ];

      for (const item of ops) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: savings.id,
            operation_type: item.op,
            amount_paise: item.amt,
            narration: item.narration,
            value_date: item.date,
          },
        });
        assert.equal(res.statusCode, 201, res.body);
      }

      // Expected: 100000 + 5000000 + 25000 - 10000 - 45050 + 20000 - 150000 - 30000 - 129900 + 15000 - 590 + 3420 = 4797880
      await assertLedgerReconciled(savings.id, '4797880');
      await assertLedgerReconciled(otherAcc.id, '50000');

      // Verify EVERY journal entry across the DB sums strictly to zero
      const unbalanced = await pool.query<{ id: string }>(
        `SELECT journal_entry_id AS id
         FROM public.journal_postings
         GROUP BY journal_entry_id
         HAVING sum(signed_amount_paise) <> 0 OR count(*) < 2`,
      );
      assert.equal(unbalanced.rowCount, 0);
    });

    test('enforces insufficient funds, overdraft rules on CURRENT accounts, and serializes concurrent debits', async () => {
      const { account: sav } = await createCustomerAndAccount({
        refSuffix: `RACE-${Date.now()}`,
        productType: 'SAVINGS',
        openingBalancePaise: '150000', // ₹1,500.00
      });

      // Single overdraft debit exceeds available funds -> 422
      const overRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: sav.id,
          operation_type: 'WITHDRAWAL',
          amount_paise: '160000',
        },
      });
      assert.equal(overRes.statusCode, 422);
      assert.equal(JSON.parse(overRes.body).error, 'INSUFFICIENT_FUNDS');
      await assertLedgerReconciled(sav.id, '150000');

      // 5 concurrent ₹600.00 debits against ₹1,500.00 balance: ONLY 2 must book (balance -> ₹300.00), 3 must fail 422
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          app.inject({
            method: 'POST',
            url: '/api/banksim/v1/transactions',
            payload: {
              account_id: sav.id,
              operation_type: 'UPI_DEBIT',
              amount_paise: '60000',
              narration: `CONCURRENT-UPI-${idx}`,
            },
          }),
        ),
      );

      const successes = results.filter((r) => r.statusCode === 201);
      const failures = results.filter((r) => r.statusCode === 422);
      assert.equal(successes.length, 2);
      assert.equal(failures.length, 3);
      await assertLedgerReconciled(sav.id, '30000');

      // CURRENT account with explicit OD limit permits controlled negative balance up to -OD limit
      const { account: curr } = await createCustomerAndAccount({
        refSuffix: `CURR-${Date.now()}`,
        productType: 'CURRENT',
        openingBalancePaise: '10000',
        overdraftLimitPaise: '50000',
      });

      const odOk = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: curr.id,
          operation_type: 'NEFT_TRANSFER',
          amount_paise: '55000',
        },
      });
      assert.equal(odOk.statusCode, 201);
      await assertLedgerReconciled(curr.id, '-45000');

      const odExceed = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: curr.id,
          operation_type: 'NEFT_TRANSFER',
          amount_paise: '10000',
        },
      });
      assert.equal(odExceed.statusCode, 422);
      await assertLedgerReconciled(curr.id, '-45000');
    });

    test('enforces concurrent request idempotency and rejects key reuse with altered payload', async () => {
      const { account } = await createCustomerAndAccount({
        refSuffix: `IDEMP-${Date.now()}`,
        productType: 'SAVINGS',
        openingBalancePaise: '100000',
      });

      const key = `idem-${Date.now()}`;
      const payload = {
        account_id: account.id,
        operation_type: 'UPI_DEBIT',
        amount_paise: '25000',
        narration: 'UPI MERCHANT IDEMP TEST',
        value_date: '2026-12-05',
        idempotency_key: key,
      };

      const [r1, r2] = await Promise.all([
        app.inject({ method: 'POST', url: '/api/banksim/v1/transactions', payload }),
        app.inject({ method: 'POST', url: '/api/banksim/v1/transactions', payload }),
      ]);

      const statuses = [r1.statusCode, r2.statusCode].sort();
      assert.deepEqual(statuses, [200, 201]);

      const b1 = JSON.parse(r1.body);
      const b2 = JSON.parse(r2.body);
      assert.equal(b1.transaction.id, b2.transaction.id);
      await assertLedgerReconciled(account.id, '75000');

      // Altered payload with same key -> 409 conflict
      const conflictRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: { ...payload, amount_paise: '30000' },
      });
      assert.equal(conflictRes.statusCode, 409);
      assert.equal(JSON.parse(conflictRes.body).error, 'IDEMPOTENCY_CONFLICT');
    });

    test('handles PENDING -> BOOKED, PENDING -> FAILED holds, invalid transitions, and immutable DB triggers', async () => {
      const { account } = await createCustomerAndAccount({
        refSuffix: `LIFE-${Date.now()}`,
        productType: 'SAVINGS',
        openingBalancePaise: '100000',
      });

      // 1. Pending debit places hold (ledger stays 100000, hold = 40000, available = 60000)
      const p1 = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: account.id,
          operation_type: 'MERCHANT_PURCHASE',
          amount_paise: '40000',
          initial_status: 'PENDING',
        },
      });
      assert.equal(p1.statusCode, 201);
      const tx1Id = JSON.parse(p1.body).transaction.id as string;

      const balDuringHold = JSON.parse(
        (await app.inject({ method: 'GET', url: `/api/banksim/v1/accounts/${account.id}/balance` })).body,
      ).balance;
      assert.equal(balDuringHold.ledger_balance_paise, '100000');
      assert.equal(balDuringHold.pending_hold_paise, '40000');
      assert.equal(balDuringHold.available_balance_paise, '60000');

      // Failing PENDING -> FAILED releases hold and leaves ledger untouched (100000)
      const failRes = await app.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${tx1Id}/fail`,
        payload: { failure_reason: 'Issuer auth timeout' },
      });
      assert.equal(failRes.statusCode, 200);
      assert.equal(JSON.parse(failRes.body).transaction.status, 'FAILED');
      await assertLedgerReconciled(account.id, '100000');

      // Cannot settle a FAILED transaction -> 409
      const badSettle = await app.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${tx1Id}/settle`,
      });
      assert.equal(badSettle.statusCode, 409);

      // 2. Pending debit settled to BOOKED captures hold and books ledger entry
      const p2 = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: account.id,
          operation_type: 'UPI_DEBIT',
          amount_paise: '25000',
          initial_status: 'PENDING',
        },
      });
      const tx2Id = JSON.parse(p2.body).transaction.id as string;
      const settleRes = await app.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${tx2Id}/settle`,
      });
      assert.equal(settleRes.statusCode, 200);
      assert.equal(JSON.parse(settleRes.body).transaction.status, 'BOOKED');
      await assertLedgerReconciled(account.id, '75000');

      // SQL append-only immutability check: direct UPDATE/DELETE on journal_postings must fail
      await assert.rejects(
        () => pool.query('UPDATE public.journal_postings SET amount_paise = 999 WHERE account_id = $1', [account.id]),
        /Append-only ledger table/,
      );
      await assert.rejects(
        () => pool.query('DELETE FROM public.bank_transactions WHERE id = $1', [tx2Id]),
        /cannot be deleted/,
      );
    });

    test('executes compensating REVERSAL entries, concurrent atomic internal transfers, cursor polling, and JSON/CSV statements', async () => {
      const { account: accA } = await createCustomerAndAccount({
        refSuffix: `STMT-A-${Date.now()}`,
        productType: 'SAVINGS',
        openingBalancePaise: '100000',
        openedDate: '2026-11-28',
      });
      const { account: accB } = await createCustomerAndAccount({
        refSuffix: `STMT-B-${Date.now()}`,
        productType: 'CURRENT',
        openingBalancePaise: '50000',
        openedDate: '2026-11-28',
      });

      // Debit inside Dec window, then reverse it inside Dec window
      const debRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: accA.id,
          operation_type: 'MERCHANT_PURCHASE',
          amount_paise: '20000',
          narration: 'CARD/REVERSED-TEST',
          value_date: '2026-12-02',
        },
      });
      assert.equal(debRes.statusCode, 201);
      const debTxnId = JSON.parse(debRes.body).transaction.id as string;

      const revRes = await app.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${debTxnId}/reverse`,
        payload: { reason: 'Merchant voided charge', value_date: '2026-12-03' },
      });
      assert.equal(revRes.statusCode, 200);
      const revBody = JSON.parse(revRes.body);
      assert.equal(revBody.reversed_transactions[0].status, 'REVERSED');
      assert.equal(revBody.compensating_transactions[0].operation_type, 'REVERSAL');
      assert.equal(revBody.compensating_transactions[0].direction, 'CREDIT');

      // Double-reversal is rejected -> 409
      const revAgain = await app.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${debTxnId}/reverse`,
      });
      assert.equal(revAgain.statusCode, 409);

      // Failed transaction must NOT appear in statement or affect closing balance
      await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: accA.id,
          operation_type: 'WITHDRAWAL',
          amount_paise: '5000',
          initial_status: 'FAILED',
          failure_reason: 'ATM dispenser fault',
          value_date: '2026-12-03',
        },
      });

      // Concurrent opposing atomic internal transfers between A & B (deadlock immunity & sum conservation)
      const [tAB, tBA] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transfers/internal',
          payload: {
            source_account_id: accA.id,
            destination_account_id: accB.id,
            amount_paise: '30000',
            value_date: '2026-12-04',
          },
        }),
        app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transfers/internal',
          payload: {
            source_account_id: accB.id,
            destination_account_id: accA.id,
            amount_paise: '10000',
            value_date: '2026-12-04',
          },
        }),
      ]);
      assert.equal(tAB.statusCode, 201, tAB.body);
      assert.equal(tBA.statusCode, 201, tBA.body);

      // A: 100000 - 20000 + 20000 - 30000 + 10000 = 80000
      // B: 50000 + 30000 - 10000 = 70000
      await assertLedgerReconciled(accA.id, '80000');
      await assertLedgerReconciled(accB.id, '70000');

      // Cursor polling across accA with limit=2 returns all transactions deterministically without gaps
      const collected: string[] = [];
      let cursor: string | undefined;
      while (true) {
        const qs = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2';
        const pageRes = await app.inject({
          method: 'GET',
          url: `/api/banksim/v1/accounts/${accA.id}/transactions${qs}`,
        });
        assert.equal(pageRes.statusCode, 200);
        const page = JSON.parse(pageRes.body) as {
          items: Array<{ id: string }>;
          next_cursor: string | null;
          has_more: boolean;
        };
        collected.push(...page.items.map((i) => i.id));
        if (!page.has_more) break;
        cursor = page.next_cursor ?? undefined;
      }
      assert.equal(new Set(collected).size, collected.length);
      assert.equal(collected.length, 6); // opening + debit + reversal + failed + internal DR + internal CR

      // Date-range statement for Dec 2026 (opening balance strictly from Nov opening funding = 100000)
      const stmtJsonRes = await app.inject({
        method: 'GET',
        url: `/api/banksim/v1/accounts/${accA.id}/statements?from_date=2026-12-01&to_date=2026-12-05&format=json`,
      });
      assert.equal(stmtJsonRes.statusCode, 200, stmtJsonRes.body);
      const { statement } = JSON.parse(stmtJsonRes.body) as {
        statement: {
          opening_balance_paise: string;
          total_credits_paise: string;
          total_debits_paise: string;
          closing_balance_paise: string;
          equation_verified: boolean;
          transactions: Array<{ status: string; running_balance_paise: string }>;
        };
      };

      assert.equal(statement.equation_verified, true);
      assert.equal(statement.opening_balance_paise, '100000');
      assert.equal(statement.total_credits_paise, '30000'); // 20000 reversal + 10000 internal CR
      assert.equal(statement.total_debits_paise, '50000'); // 20000 original debit + 30000 internal DR
      assert.equal(statement.closing_balance_paise, '80000');
      assert.equal(statement.transactions.some((t) => t.status === 'FAILED'), false);
      assert.equal(
        statement.transactions[statement.transactions.length - 1].running_balance_paise,
        '80000',
      );

      // CSV export matches expected RFC-4180 format
      const stmtCsvRes = await app.inject({
        method: 'GET',
        url: `/api/banksim/v1/accounts/${accA.id}/statements?from_date=2026-12-01&to_date=2026-12-05&format=csv`,
      });
      assert.equal(stmtCsvRes.statusCode, 200);
      assert.match(stmtCsvRes.headers['content-type'] as string, /^text\/csv/);
      assert.ok(stmtCsvRes.body.includes('XXXX'));
      assert.ok(stmtCsvRes.body.includes('80000'));
    });
  },
);
