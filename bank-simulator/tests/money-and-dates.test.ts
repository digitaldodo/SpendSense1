import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPaiseToDecimalINR,
  MAX_POSTGRES_BIGINT,
  parseNonNegativePaise,
  parsePositivePaise,
  parseSignedPaiseFromDb,
  serializePaise,
} from '../src/shared/money.js';
import {
  addDaysIst,
  addMonthsIst,
  addWeeksIst,
  daysBetweenIst,
  parseCalendarDate,
  toIstDateString,
  validateDateRange,
} from '../src/shared/ist-date.js';
import { formatStatementCsv, type AccountStatementDTO } from '../src/modules/statements/statement.service.js';
import { SeededPrng } from '../src/modules/simulation/prng.js';

describe('BankSim Exact Paise Math, IST Calendar Semantics & Deterministic PRNG', () => {
  test('parses positive & zero decimal integer strings into exact bigint beyond Number.MAX_SAFE_INTEGER', () => {
    assert.equal(parsePositivePaise('1'), 1n);
    assert.equal(parseNonNegativePaise('0'), 0n);

    const beyondSafeNumber = '9007199254740999';
    const parsed = parsePositivePaise(beyondSafeNumber);
    assert.equal(parsed, 9007199254740999n);
    assert.equal(serializePaise(parsed), beyondSafeNumber);

    assert.equal(parsePositivePaise(MAX_POSTGRES_BIGINT.toString()), MAX_POSTGRES_BIGINT);
    assert.equal(formatPaiseToDecimalINR(125050n), '1250.50');
    assert.equal(formatPaiseToDecimalINR(-505n), '-5.05');
  });

  test('rejects floating-point numbers, decimal rupees strings, negatives, and zero for parsePositivePaise', () => {
    assert.throws(() => parsePositivePaise(100 as unknown));
    assert.throws(() => parsePositivePaise('100.50'));
    assert.throws(() => parsePositivePaise('0'));
    assert.throws(() => parsePositivePaise('-500'));
    assert.throws(() => parsePositivePaise('10,000'));
    assert.throws(() => parsePositivePaise('9223372036854775808'));
    assert.throws(() => parseSignedPaiseFromDb(42 as unknown));
  });

  test('resolves Asia/Kolkata calendar dates and stepping deterministically across month lengths', () => {
    // 2026-12-04T19:00:00Z == 2026-12-05T00:30:00+05:30 (already next day in IST)
    const utcEvening = new Date('2026-12-04T19:00:00.000Z');
    assert.equal(toIstDateString(utcEvening), '2026-12-05');

    assert.equal(addDaysIst('2026-12-31', 1), '2027-01-01');
    assert.equal(addWeeksIst('2026-12-01', 1), '2026-12-08');
    // Clamps month-end safely rather than overflowing Jan 31 -> Mar 03
    assert.equal(addMonthsIst('2026-01-31', 1), '2026-02-28');
    assert.equal(addMonthsIst('2024-01-31', 1), '2024-02-29');
    assert.equal(daysBetweenIst('2026-12-01', '2026-12-31'), 30);

    assert.equal(parseCalendarDate('2026-02-28'), '2026-02-28');
    assert.throws(() => parseCalendarDate('2026-02-31'));
    assert.throws(() => parseCalendarDate('2026-04-31'));
    assert.throws(() => validateDateRange('2026-12-10', '2026-12-01'));
  });

  test('SeededPrng produces identical sequences and forks across independent runs', () => {
    const a = SeededPrng.fromSeed('spendsense-demo|2026-12-01');
    const b = SeededPrng.fromSeed('spendsense-demo|2026-12-01');
    const c = SeededPrng.fromSeed('spendsense-demo|2026-12-02');

    const seqA = Array.from({ length: 10 }, () => a.paiseInRange(10000n, 90000n, 100n));
    const seqB = Array.from({ length: 10 }, () => b.paiseInRange(10000n, 90000n, 100n));
    const seqC = Array.from({ length: 10 }, () => c.paiseInRange(10000n, 90000n, 100n));

    assert.deepEqual(seqA, seqB);
    assert.notDeepEqual(seqA, seqC);
    assert.equal(a.fork('upi').int(1, 100000), b.fork('upi').int(1, 100000));
  });

  test('formats CSV statements with CRLF lines and CWE-1236 formula neutralization', () => {
    const sample: AccountStatementDTO = {
      statement_generated_at: '2026-12-05T03:00:00.000Z',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      from_date: '2026-12-01',
      to_date: '2026-12-05',
      account: {
        account_id: 'acc-1',
        account_number_masked: 'XXXX1234',
        ifsc_code: 'BSIM0000001',
        institution_name: 'BankSim Synthetic Bank',
        product_type: 'SAVINGS',
        customer_name: 'Aarav Test',
        customer_mobile_masked: 'XXXXXX4321',
      },
      opening_balance_paise: '0',
      opening_balance_inr: '0.00',
      total_credits_paise: '50000',
      total_debits_paise: '0',
      closing_balance_paise: '50000',
      closing_balance_inr: '500.00',
      credit_count: 1,
      debit_count: 0,
      equation_verified: true,
      transactions: [
        {
          transaction_id: 'tx-1',
          external_transaction_id: 'BSIM-TXN-1',
          transaction_date: '2026-12-02',
          booked_at: '2026-12-02T05:00:00.000Z',
          operation_type: 'DEPOSIT',
          direction: 'CREDIT',
          status: 'BOOKED',
          narration: '=cmd|calc',
          reference_number: 'BSIMUTR001',
          debit_paise: '0',
          credit_paise: '50000',
          running_balance_paise: '50000',
          running_balance_inr: '500.00',
        },
      ],
    };

    const csv = formatStatementCsv(sample);
    assert.ok(csv.includes('"\'=cmd|calc"'));
    assert.ok(csv.endsWith('\r\n'));
  });
});
