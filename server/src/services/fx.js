// The Bank of Canada's published US dollar rate for a day (docs/office/supplier-invoices.md, US dollars).
// Only a date goes out. Offered as a suggestion: a person picks it or types what their card was charged.
import { request } from '../integrations/http.js';

const cache = new Map();
const DAY = 86_400_000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/** { rate, date } for that day, or the last business day before it; null when none is published. Throws ProviderError. */
export async function usdRate(day, { today = iso(Date.now()) } = {}) {
  const end = day > today ? today : day;
  if (cache.has(end)) return cache.get(end);
  const r = await request('bankofcanada', `https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=${iso(Date.parse(end) - 10 * DAY)}&end_date=${end}`, { timeoutMs: 8000 });
  const seen = (Array.isArray(r.json?.observations) ? r.json.observations : []).map((o) => ({ date: String(o?.d || ''), rate: Number(o?.FXUSDCAD?.v) }))
    .filter((o) => /^\d{4}-\d{2}-\d{2}$/.test(o.date) && o.date <= end && o.rate > 0.5 && o.rate < 3).sort((a, b) => b.date.localeCompare(a.date));
  const out = seen[0] || null;
  // A day still in progress may get its rate later: only settled days are kept.
  if (out && end < today) { if (cache.size > 2000) cache.clear(); cache.set(end, out); }
  return out;
}
export const forgetRates = () => cache.clear();
