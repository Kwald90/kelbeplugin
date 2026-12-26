// The rows of a supplier's Excel or CSV invoice, for services/supplier-mail.js. Runs in the worker
// process, and there in a thread of its own with a memory limit and a deadline: a small .xlsx can unpack
// to gigabytes or be shaped to keep a parser busy, and one company's file must not hold up the rest.
import { Worker } from 'node:worker_threads';

export const SHEET_MAX_BYTES = 10 * 1024 * 1024;
const LIMITS = { maxBytes: 60 * 1024 * 1024, maxRows: 4000 };

/**
 * @param {Uint8Array} bytes an .xlsx, or CSV text
 * @returns {Promise<{ name: string, rows: string[][] }[]>} the sheets with something in them; [] when it can't be read. Never throws.
 */
export function sheetRead(bytes, { timeoutMs = 15_000 } = {}) {
  if (!bytes?.byteLength || bytes.byteLength > SHEET_MAX_BYTES) return Promise.resolve([]);
  return new Promise((resolve) => {
    let done = false;
    const w = new Worker(new URL('./sheet-worker.js', import.meta.url), { workerData: { bytes: new Uint8Array(bytes), ...LIMITS }, resourceLimits: { maxOldGenerationSizeMb: 256 }, stdout: true, stderr: true });
    const finish = (sheets) => { if (done) return; done = true; clearTimeout(timer); w.terminate().catch(() => {}); resolve(sheets); };
    const timer = setTimeout(() => finish([]), timeoutMs);
    w.once('message', (m) => finish(Array.isArray(m?.sheets) ? m.sheets : []));
    w.once('error', () => finish([]));
    w.once('exit', () => finish([]));
  });
}
