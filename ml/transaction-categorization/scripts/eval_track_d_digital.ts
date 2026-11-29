import fs from 'node:fs';
import path from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractTableFromPdfItems, normalizeStatementTable, type PdfTextItem } from '../../../frontend/src/features/imports/statement-parser';

interface AgamiTxType1 {
  date: string;
  value_date?: string;
  description: string;
  debit: number | null;
  credit: number | null;
  balance: number;
  failed?: boolean;
}

interface AgamiTxType2 {
  date: string;
  value_date?: string;
  txn_posted_date?: string;
  description: string;
  cr_dr: string;
  transaction_amount: number;
  available_balance: number;
  failed?: boolean;
}

interface AgamiStatementJson {
  bank_name: string;
  opening_balance: number;
  closing_balance: number;
  start_date: string;
  end_date: string;
  transactions: Array<AgamiTxType1 | AgamiTxType2>;
}

function normalizeDescForMatch(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isoDatePrefix(d: string): string {
  const s = String(d || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return s.slice(0, 10);
}

function toPaise(n: number | null | undefined): number {
  if (n === null || n === undefined || Number.isNaN(n)) return 0;
  return Math.round(Number(n) * 100);
}

async function evaluateFolder(folderPath: string, folderLabel: string, limit = 100) {
  const jsonFiles = fs.readdirSync(folderPath).filter((f) => f.endsWith('.json')).sort().slice(0, limit);
  let totalGtTx = 0;
  let totalGtNonFailedTx = 0;
  let totalPredRows = 0;
  let matchedByAmtDateType = 0;
  let matchedExactDesc = 0;
  let openingBalExact = 0;
  let closingBalExact = 0;
  let zeroRowStatements = 0;
  let headerRecognizedStatements = 0;
  let gtSelfReconciledStmts = 0;
  let parserReconciledWhenGtValid = 0;
  let parserFlaggedWhenGtBroken = 0;
  let totalPdfParseMs = 0;
  let totalPages = 0;

  const failureReasons: Record<string, number> = {};
  const sampleMismatches: Array<Record<string, unknown>> = [];

  for (const jf of jsonFiles) {
    const stem = jf.replace(/\.json$/, '');
    const gt: AgamiStatementJson = JSON.parse(fs.readFileSync(path.join(folderPath, jf), 'utf8'));
    const pdfBuf = new Uint8Array(fs.readFileSync(path.join(folderPath, `${stem}.pdf`)));

    const t0 = performance.now();
    const loadingTask = pdfjs.getDocument({ data: pdfBuf, verbosity: 0 });
    const doc = await loadingTask.promise;
    const pages: PdfTextItem[][] = [];
    let heading = '';
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: PdfTextItem[] = [];
      for (const it of content.items) {
        if (!it || !('str' in it) || typeof it.str !== 'string' || !it.str.trim()) continue;
        items.push({
          text: it.str,
          x: it.transform[4],
          y: it.transform[5],
          width: (it as { width?: number }).width,
        });
      }
      pages.push(items);
      if (p === 1) heading += ' ' + items.slice(0, 40).map((i) => i.text).join(' ');
    }
    totalPages += doc.numPages;
    await loadingTask.destroy();

    const table = extractTableFromPdfItems(pages);
    const parsed = normalizeStatementTable(table, `${stem}.pdf ${heading}`);
    totalPdfParseMs += performance.now() - t0;

    if (!parsed.mappingRequired) headerRecognizedStatements++;
    if (parsed.rows.length === 0) {
      zeroRowStatements++;
      const reason = parsed.warnings.at(-1) || 'zero_rows';
      failureReasons[reason] = (failureReasons[reason] || 0) + 1;
    }

    const gtOpenPaise = toPaise(gt.opening_balance);
    const gtClosePaise = toPaise(gt.closing_balance);
    if (parsed.openingBalancePaise === String(gtOpenPaise)) openingBalExact++;
    if (parsed.closingBalancePaise === String(gtClosePaise)) closingBalExact++;

    let sumCr = 0;
    let sumDr = 0;
    const gtItems = gt.transactions.map((tx) => {
      const isT1 = 'debit' in tx;
      const isFailed = Boolean(tx.failed);
      let type: 'income' | 'expense' = 'expense';
      let amtPaise = 0;
      if (isT1) {
        const d = toPaise((tx as AgamiTxType1).debit);
        const c = toPaise((tx as AgamiTxType1).credit);
        if (c > 0) { type = 'income'; amtPaise = c; sumCr += c; }
        else { type = 'expense'; amtPaise = d; sumDr += d; }
      } else {
        const t2 = tx as AgamiTxType2;
        amtPaise = isFailed ? 0 : toPaise(t2.transaction_amount);
        type = String(t2.cr_dr).toUpperCase() === 'CR' ? 'income' : 'expense';
        if (!isFailed) {
          if (type === 'income') sumCr += amtPaise;
          else sumDr += amtPaise;
        }
      }
      return {
        date: isoDatePrefix(tx.date),
        type,
        amtPaise,
        isFailed,
        descNorm: normalizeDescForMatch(tx.description),
        descRaw: tx.description,
      };
    });

    const gtValidMath = Math.abs((gtOpenPaise + sumCr - sumDr) - gtClosePaise) <= 5;
    if (gtValidMath) {
      gtSelfReconciledStmts++;
      if (parsed.isReconciled === true) parserReconciledWhenGtValid++;
    } else if (parsed.rows.length > 0 && parsed.isReconciled === false) {
      parserFlaggedWhenGtBroken++;
    }

    totalGtTx += gtItems.length;
    const nonFailedGt = gtItems.filter((g) => !g.isFailed && g.amtPaise > 0);
    totalGtNonFailedTx += nonFailedGt.length;
    totalPredRows += parsed.rows.length;

    // Bipartite greedy match on (date, type, amountPaise)
    const used = new Set<number>();
    for (const pr of parsed.rows) {
      let bestIdx = -1;
      let bestScore = -1;
      for (let i = 0; i < nonFailedGt.length; i++) {
        if (used.has(i)) continue;
        const g = nonFailedGt[i];
        if (g.date === pr.date && g.type === pr.type && g.amtPaise === pr.amountPaise) {
          const pn = normalizeDescForMatch(pr.description);
          const overlap = g.descNorm === pn ? 3 : (g.descNorm.startsWith(pn.slice(0, 12)) || pn.startsWith(g.descNorm.slice(0, 12)) ? 2 : 1);
          if (overlap > bestScore) { bestScore = overlap; bestIdx = i; }
        }
      }
      if (bestIdx >= 0) {
        used.add(bestIdx);
        matchedByAmtDateType++;
        if (bestScore === 3) matchedExactDesc++;
        else if (sampleMismatches.length < 5) {
          sampleMismatches.push({
            file: stem,
            reason: 'partial_desc_match',
            gt_desc: nonFailedGt[bestIdx].descRaw,
            parsed_desc: pr.description,
          });
        }
      } else if (sampleMismatches.length < 8) {
        sampleMismatches.push({
          file: stem,
          reason: 'unmatched_parsed_row',
          date: pr.date,
          type: pr.type,
          amountPaise: pr.amountPaise,
          desc: pr.description,
        });
      }
    }
  }

  const precision = totalPredRows ? matchedByAmtDateType / totalPredRows : 0;
  const recall = totalGtNonFailedTx ? matchedByAmtDateType / totalGtNonFailedTx : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    folder: folderLabel,
    statements_evaluated: jsonFiles.length,
    total_pages: totalPages,
    total_gt_transactions: totalGtTx,
    total_gt_non_failed_tx: totalGtNonFailedTx,
    total_parsed_rows: totalPredRows,
    header_recognized_statements: headerRecognizedStatements,
    zero_row_statements: zeroRowStatements,
    opening_balance_exact_matches: openingBalExact,
    closing_balance_exact_matches: closingBalExact,
    gt_self_reconciling_statements: gtSelfReconciledStmts,
    parser_reconciled_on_valid_gt: `${parserReconciledWhenGtValid}/${gtSelfReconciledStmts}`,
    parser_flagged_on_discrepant_gt: parserFlaggedWhenGtBroken,
    row_precision_date_type_amt: Number(precision.toFixed(4)),
    row_recall_date_type_amt: Number(recall.toFixed(4)),
    row_f1_date_type_amt: Number(f1.toFixed(4)),
    exact_narration_match_of_matched: matchedExactDesc,
    exact_narration_match_rate: Number((matchedExactDesc / (totalGtNonFailedTx || 1)).toFixed(4)),
    ms_per_statement: Number((totalPdfParseMs / (jsonFiles.length || 1)).toFixed(2)),
    ms_per_page: Number((totalPdfParseMs / (totalPages || 1)).toFixed(2)),
    failure_reasons: failureReasons,
    sample_mismatches: sampleMismatches,
  };
}

async function main() {
  const ds2Train = path.resolve(__dirname, '..', 'data', 'external', 'agami-statements', 'train');
  const resT1 = await evaluateFolder(path.join(ds2Train, 'India_Bank_Statement_Digital_Type1'), 'Digital_Type1', 100);
  const resT2 = await evaluateFolder(path.join(ds2Train, 'India_Bank_Statement_Digital_Type2'), 'Digital_Type2', 100);
  const report = {
    track: 'D_agami_indian_business_statements_digital',
    note: 'Evaluates SpendSense pdfjs-dist + extractTableFromPdfItems + normalizeStatementTable against ALL 200 digital synthetic Indian business current-account PDFs.',
    digital_type1: resT1,
    digital_type2: resT2,
  };
  const outName = process.argv[2] || 'baseline-track-d-digital.json';
  const outPath = path.resolve(__dirname, '..', outName);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
