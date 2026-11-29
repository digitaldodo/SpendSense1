import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { alignOcrRows, ocrLinesToTable, requireOcrReview, type OcrCell } from '../../../frontend/src/features/imports/statement-ocr';
import { normalizeStatementTable } from '../../../frontend/src/features/imports/statement-parser';

const require = createRequire(import.meta.url);

interface PageManifestEntry {
  kind: string;
  stem: string;
  page: number;
  img: string;
  w: number;
  h: number;
  digital_ref_text: string;
}

interface TsvWord {
  level: number;
  block: number;
  par: number;
  line: number;
  left: number;
  top: number;
  width: number;
  height: number;
  conf: number;
  text: string;
}

function parseTsvWords(tsv: string): TsvWord[] {
  const words: TsvWord[] = [];
  for (const line of tsv.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const c = line.split('\t');
    if (c.length < 12) continue;
    const level = Number(c[0]);
    const text = (c[11] || '').trim();
    if (level !== 5 || !text) continue;
    words.push({
      level,
      block: Number(c[2]),
      par: Number(c[3]),
      line: Number(c[4]),
      left: Number(c[6]),
      top: Number(c[7]),
      width: Number(c[8]),
      height: Number(c[9]),
      conf: Number(c[10]),
      text,
    });
  }
  return words;
}

/** Standard Levenshtein edit distance normalized into Character Error Rate (CER) on bounded lines/snippets. */
function charEditDistance(a: string, b: string): number {
  const s1 = a.replace(/\s+/g, ' ').trim();
  const s2 = b.replace(/\s+/g, ' ').trim();
  // Limit string length for O(nm) guard while covering full statement sample cleanly
  const m = Math.min(s1.length, 2500);
  const n = Math.min(s2.length, 2500);
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const c1 = s1.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = c1 === s2.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev; prev = curr; curr = tmp;
  }
  return prev[n];
}

function groupWordsAsStatementImport(words: TsvWord[], imgWidth: number, sortDescendingBug: boolean): OcrCell[][] {
  const rowMap = new Map<number, TsvWord[]>();
  for (const w of words) {
    const centerY = w.top + w.height / 2;
    const rowKey = Math.round(centerY / 8) * 8;
    const arr = rowMap.get(rowKey) || [];
    arr.push(w);
    rowMap.set(rowKey, arr);
  }
  const threshold = imgWidth * 0.025;
  const entries = [...rowMap.entries()].sort((a, b) => (sortDescendingBug ? b[0] - a[0] : a[0] - b[0]));
  return entries.map(([, ws]) => {
    const sorted = ws.sort((a, b) => a.left - b.left);
    const cells: OcrCell[] = [];
    let group = [sorted[0]];
    for (const w of sorted.slice(1)) {
      if (w.left - (group[group.length - 1].left + group[group.length - 1].width) > threshold) {
        cells.push({
          text: group.map((x) => x.text).join(' '),
          center: (group[0].left + (group[group.length - 1].left + group[group.length - 1].width)) / 2,
        });
        group = [w];
      } else {
        group.push(w);
      }
    }
    if (group.length) {
      cells.push({
        text: group.map((x) => x.text).join(' '),
        center: (group[0].left + (group[group.length - 1].left + group[group.length - 1].width)) / 2,
      });
    }
    return cells;
  });
}

async function runOcrForLang(manifest: PageManifestEntry[], lang: 'eng+hin' | 'eng', maxPagesPerKind = 6) {
  const ocrDir = path.resolve(__dirname, '..', '..', '..', 'frontend', 'public', 'ocr');
  const factory = require(path.join(ocrDir, 'tesseract-core-lstm.wasm.js'));
  const Core = await factory({ wasmBinary: fs.readFileSync(path.join(ocrDir, 'tesseract-core-lstm.wasm')) });
  Core.FS.writeFile('/eng.traineddata', zlib.gunzipSync(fs.readFileSync(path.join(ocrDir, 'eng.traineddata.gz'))));
  if (lang === 'eng+hin') {
    Core.FS.writeFile('/hin.traineddata', zlib.gunzipSync(fs.readFileSync(path.join(ocrDir, 'hin.traineddata.gz'))));
  }
  const api = new Core.TessBaseAPI();
  const rc = api.Init('/', lang, 1);
  if (rc !== 0) throw new Error(`Tess Init failed: ${rc}`);
  api.SetVariable('preserve_interword_spaces', '1');
  api.SetVariable('user_defined_dpi', '180');

  const pagesDir = path.resolve(__dirname, '..', 'data', 'processed', 'ocr_tmp', 'pages');
  const selected = [
    ...manifest.filter((m) => m.kind.includes('Type1')).slice(0, maxPagesPerKind),
    ...manifest.filter((m) => m.kind.includes('Type2')).slice(0, maxPagesPerKind),
  ];

  let totalMs = 0;
  let totalCerDist = 0;
  let totalRefChars = 0;
  let sumConf = 0;
  let devanagariCharCount = 0;

  // Group per statement to evaluate StatementImport upside-down vs top-down row parsing!
  const byStmt = new Map<string, { kind: string; stem: string; buggyCells: OcrCell[][]; topDownCells: OcrCell[][]; meanConf: number[]; pages: number }>();

  for (const item of selected) {
    const imgBuf = fs.readFileSync(path.join(pagesDir, item.img));
    Core.FS.writeFile('/input', imgBuf);
    const t0 = performance.now();
    api.SetImageFile('/input');
    api.Recognize(0);
    const txt = api.GetUTF8Text();
    const tsv = api.GetTSVText(0);
    const conf = api.MeanTextConf();
    const recMs = performance.now() - t0;
    totalMs += recMs;
    console.log(`[ocr:${lang}] ${item.img} rec_ms=${Math.round(recMs)} conf=${conf}`);
    sumConf += conf;
    devanagariCharCount += (txt.match(/[\u0900-\u097F]/g) || []).length;

    const refNorm = item.digital_ref_text.replace(/\s+/g, ' ').trim();
    const ocrNorm = txt.replace(/\s+/g, ' ').trim();
    const refLen = Math.min(refNorm.length, 2500);
    totalRefChars += refLen;
    totalCerDist += charEditDistance(refNorm, ocrNorm);

    const words = parseTsvWords(tsv);
    const k = `${item.kind}/${item.stem}`;
    const entry = byStmt.get(k) || { kind: item.kind, stem: item.stem, buggyCells: [], topDownCells: [], meanConf: [], pages: 0 };
    entry.buggyCells.push(...groupWordsAsStatementImport(words, item.w, true));
    entry.topDownCells.push(...groupWordsAsStatementImport(words, item.w, false));
    entry.meanConf.push(conf);
    entry.pages++;
    byStmt.set(k, entry);
  }
  api.End();

  const parseSummary = { buggy_descending_sort: { rows_extracted: 0, statements_with_header: 0 }, fixed_topdown_sort: { rows_extracted: 0, statements_with_header: 0 } };
  const samples: Array<Record<string, unknown>> = [];
  for (const [k, st] of byStmt.entries()) {
    const avgC = st.meanConf.reduce((a, b) => a + b, 0) / st.meanConf.length;
    const pBug = requireOcrReview(normalizeStatementTable(alignOcrRows(st.buggyCells), k), avgC);
    const pFix = requireOcrReview(normalizeStatementTable(alignOcrRows(st.topDownCells), k), avgC);
    parseSummary.buggy_descending_sort.rows_extracted += pBug.rows.length;
    if (!pBug.mappingRequired) parseSummary.buggy_descending_sort.statements_with_header++;
    parseSummary.fixed_topdown_sort.rows_extracted += pFix.rows.length;
    if (!pFix.mappingRequired) parseSummary.fixed_topdown_sort.statements_with_header++;
    samples.push({
      stmt: k,
      pages_evaluated: st.pages,
      avg_conf: Number(avgC.toFixed(1)),
      buggy_b_minus_a_rows: pBug.rows.length,
      buggy_mapping_required: Boolean(pBug.mappingRequired),
      fixed_a_minus_b_rows: pFix.rows.length,
      fixed_mapping_required: Boolean(pFix.mappingRequired),
    });
  }

  return {
    lang,
    pages_evaluated: selected.length,
    ms_per_page: Number((totalMs / selected.length).toFixed(1)),
    mean_tesseract_conf: Number((sumConf / selected.length).toFixed(2)),
    cer_vs_digital_text: Number((totalCerDist / (totalRefChars || 1)).toFixed(4)),
    spurious_devanagari_chars: devanagariCharCount,
    statement_parsing: parseSummary,
    per_statement: samples,
  };
}

async function main() {
  const manifestPath = path.resolve(__dirname, '..', 'data', 'processed', 'ocr_tmp', 'pages', 'ocr_eval_manifest.json');
  const manifest: PageManifestEntry[] = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  // Evaluate eng+hin (current StatementImport.tsx default) across 4 pages (2 Type1 + 2 Type2) AND eng across same 4 pages
  const engHinRes = await runOcrForLang(manifest, 'eng+hin', 2);
  const engRes = await runOcrForLang(manifest, 'eng', 2);
  const out = {
    track: 'D_agami_scanned_ocr_baseline',
    note: 'Uses SpendSense WASM TesseractCore LSTM engine (public/ocr/tesseract-core-lstm.wasm + eng/hin.traineddata.gz). Evaluates StatementImport.tsx b[0]-a[0] vs top-down a[0]-b[0] sorting and eng+hin vs eng speed/hallucinations.',
    eng_hin_baseline: engHinRes,
    eng_only_comparison: engRes,
  };
  const outIdx = process.argv.indexOf('--out');
  const outPath =
    outIdx >= 0 && process.argv[outIdx + 1]
      ? path.resolve(process.cwd(), process.argv[outIdx + 1])
      : path.resolve(__dirname, '..', 'baseline-track-d-ocr.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log('Saved Track D OCR report to:', outPath);
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
