// Worker thread for email/sheet-text.js: one spreadsheet in, plain rows out. A file from outside can be
// built to be slow or huge to open, so it is read here, where the parent can stop it.
import { parentPort, workerData } from 'node:worker_threads';
import { decodeText, looksLikeXlsx, parseCSV, readWorkbook } from '../../../electrical-app/js/lib/csv.js';

const { bytes, maxBytes, maxRows } = workerData;
const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const trim = (rows) => rows.slice(0, maxRows).map((r) => r.slice(0, 60).map((c) => String(c ?? '').slice(0, 1000)));
try {
  const sheets = looksLikeXlsx(buf) ? await readWorkbook(buf, { maxBytes, maxSheets: 200 }) : [{ name: '', rows: parseCSV(decodeText(buf)) }];
  parentPort.postMessage({ sheets: sheets.map((s) => ({ name: String(s.name || '').slice(0, 100), rows: trim(s.rows) })) });
} catch (e) {
  parentPort.postMessage({ error: String(e?.message || 'unreadable').slice(0, 200) });
}
