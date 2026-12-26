// The toolbox (docs/modules/toolbox.md): every tool with its serial number, where it is right now, who
// has it, and when its warranty runs out. Pure: the Toolbox screen, the dashboard, the job page and the
// tests use it.
//
// A tool says where it is itself (status, jobId, holderId, outAt), so one glance answers "where is my
// drill". Every change also writes a toolMoves record, which is never edited: that is its history.
import { lineName } from './parts.js';

const text = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const DAY = 86_400_000;
const days = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

export const TOOL_STATUSES = ['in', 'out', 'repair', 'lost', 'sold'];
export const TOOL_STATUS_LABEL = { in: 'In the shop', out: 'Out', repair: 'At repair', lost: 'Missing', sold: 'Gone' };
export const TOOL_STATUS_TONE = { in: 'success', out: 'info', repair: 'warning', lost: 'danger', sold: 'neutral' };
export const TOOL_CATEGORIES = ['Power tools', 'Batteries and chargers', 'Hand tools', 'Testers and meters', 'Lasers and levels', 'Ladders and scaffold', 'Benders and fish tapes', 'Safety gear', 'Other'];
export const MOVE_LABEL = { add: 'Added', out: 'Signed out', in: 'Brought back', repair: 'Sent for repair', lost: 'Reported missing', found: 'Found', sold: 'Sold or scrapped' };
export const statusOf = (t) => (TOOL_STATUSES.includes(t?.status) ? t.status : 'in');

/** Makers whose names are read off a label or a typed list. */
export const MAKES = ['Milwaukee', 'DeWalt', 'Makita', 'Hilti', 'Bosch', 'Ridgid', 'Ryobi', 'Metabo', 'Festool', 'Klein', 'Fluke', 'Greenlee', 'Ideal', 'Southwire', 'Knipex', 'Stabila', 'Johnson', 'Leica', 'Topcon', 'Werner', 'Louisville', 'Featherlite', 'Honda', 'Husqvarna', 'Stihl', 'Stanley', 'Craftsman', 'Mastercraft', 'Maximum', 'Porter-Cable', 'Black+Decker', 'Dremel', 'Megger', 'Flir', 'Amprobe', 'Hioki', 'Extech', 'Rothenberger', 'Panduit', 'Gardner Bender', 'Rack-A-Tiers', 'Lincoln', 'Miller', 'Paslode', 'Hitachi', 'Hikoki', 'Generac', 'Champion'];
/** The maker named in a piece of text, spelled properly, or ''. */
export function makeIn(s) {
  const t = ` ${String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  return MAKES.find((m) => t.includes(` ${m.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `)) || '';
}

// ---- moving a tool -----------------------------------------------------------------------------------

const EMPTY = { jobId: null, holderId: null, holderName: null, outAt: null, dueBack: null, placeNote: null };
/**
 * One change of place: { patch, move } to save on the tool and in its history. `kind` is a MOVE_LABEL
 * key. Going out needs a job or a person; the rest clear both.
 */
export function moveTool(tool, kind, { jobId = null, holderId = null, holderName = '', dueBack = null, note = '', at, by = null, byName: who = '' } = {}) {
  if (!MOVE_LABEL[kind] || kind === 'add') throw new Error('Unknown move.');
  const out = kind === 'out';
  if (out && !jobId && !holderId && !text(holderName, 80)) throw new Error('Pick a job or a person.');
  const clean = text(note, 300);
  const status = { out: 'out', in: 'in', found: 'in', repair: 'repair', lost: 'lost', sold: 'sold' }[kind];
  const patch = out
    ? { status, jobId: jobId || null, holderId: holderId || null, holderName: text(holderName, 80) || null, outAt: at, dueBack: isDay(dueBack) ? dueBack : null, placeNote: clean || null }
    // Missing: keep the last job and person, they are the first place to look.
    : kind === 'lost' ? { status, dueBack: null, placeNote: clean || null } : { ...EMPTY, status, placeNote: clean || null, ...(kind === 'repair' ? { outAt: at } : {}) };
  return { patch, move: { toolId: tool.id, kind, at, jobId: patch.jobId ?? (kind === 'lost' ? tool.jobId || null : null), holderId: patch.holderId || null, holderName: patch.holderName || null, dueBack: patch.dueBack || null, note: clean, by, byName: text(who, 80), fromJobId: tool.jobId || null } };
}

/** What a person can do with a tool where it is now. */
export function toolActions(tool, { manager = true } = {}) {
  const s = statusOf(tool);
  const list = s === 'out' ? ['in', 'out', 'repair', 'lost'] : s === 'in' ? ['out', 'repair', 'lost'] : s === 'repair' ? ['in', 'out'] : s === 'lost' ? ['found'] : manager ? ['in'] : [];
  return manager && s !== 'sold' ? [...list, 'sold'] : list;
}

// ---- reading it back ------------------------------------------------------------------------------------

/** "Dairy barn · Sam": where a tool is, in words. `jobName(id)`, `personName(id)` give the names. */
export function whereIs(tool, { jobName = () => '', personName = () => '' } = {}) {
  const s = statusOf(tool);
  const who = (tool.holderId && personName(tool.holderId)) || tool.holderName || '';
  const at = [tool.jobId ? jobName(tool.jobId) || 'a job that was removed' : '', who].filter(Boolean).join(' · ');
  if (s === 'out') return at || 'Out';
  if (s === 'lost') return at ? `Missing, last at ${at}` : 'Missing';
  if (s === 'repair') return tool.placeNote ? `At repair: ${tool.placeNote}` : 'At repair';
  if (s === 'sold') return tool.placeNote || 'Sold or scrapped';
  return tool.home ? `In the shop: ${tool.home}` : 'In the shop';
}

export const isOverdue = (t, today) => statusOf(t) === 'out' && isDay(t.dueBack) && t.dueBack < today;

/** The warranty: { state: 'none' | 'ok' | 'soon' | 'over', days, end }. "Soon" is the last 30 days. */
export function warranty(tool, today) {
  if (!isDay(tool?.warrantyEnd)) return { state: 'none', days: null, end: null };
  const left = days(today, tool.warrantyEnd);
  return { state: left < 0 ? 'over' : left <= 30 ? 'soon' : 'ok', days: left, end: tool.warrantyEnd };
}
/** A date some years on ("3 years from the day it was bought"). Feb 29 becomes Feb 28. */
export function yearsOn(day, years) {
  if (!isDay(day)) return '';
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${y + years}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** What wants somebody's attention: { overdue, warranty, lost } lists of tools. */
export function toolAlerts(tools = [], today) {
  const live = tools.filter((t) => statusOf(t) !== 'sold');
  return { overdue: live.filter((t) => isOverdue(t, today)).sort((a, b) => a.dueBack.localeCompare(b.dueBack)), warranty: live.filter((t) => warranty(t, today).state === 'soon').sort((a, b) => a.warrantyEnd.localeCompare(b.warrantyEnd)), lost: live.filter((t) => statusOf(t) === 'lost') };
}

export const toolTitle = (t) => t?.name || [t?.make, t?.model].filter(Boolean).join(' ') || 'Tool';
export const toolSub = (t) => [t?.make && !toolTitle(t).toLowerCase().includes(t.make.toLowerCase()) ? t.make : null, t?.model, t?.serial ? `S/N ${t.serial}` : null].filter(Boolean).join(' · ');
export function toolMatches(tool, q, names = {}) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [tool.name, tool.make, tool.model, tool.serial, tool.tag, tool.category, tool.notes, whereIs(tool, names)].join(' ').toLowerCase();
  const tight = hay.replace(/[^a-z0-9 ]/g, '');
  return words.every((w) => hay.includes(w) || (w.replace(/[^a-z0-9]/g, '') && tight.includes(w.replace(/[^a-z0-9]/g, ''))));
}

/** Tools out on jobs and with people: [{ key, jobId, holder, tools }], jobs first. */
export function byPlace(tools = [], { jobName = () => '', personName = () => '' } = {}) {
  const groups = new Map();
  for (const t of tools) {
    const s = statusOf(t);
    const who = (t.holderId && personName(t.holderId)) || t.holderName || '';
    const [key, name, order] = s === 'out' ? (t.jobId ? [`job:${t.jobId}`, jobName(t.jobId) || 'A job that was removed', 0] : [`who:${t.holderId || who}`, who ? `With ${who}` : 'Out', 1])
      : s === 'lost' ? ['lost', 'Missing', 2] : s === 'repair' ? ['repair', 'At repair', 3] : s === 'sold' ? ['sold', 'Sold or scrapped', 5] : ['in', 'In the shop', 4];
    if (!groups.has(key)) groups.set(key, { key, name, order, jobId: s === 'out' ? t.jobId || null : null, tools: [] });
    groups.get(key).tools.push(t);
  }
  for (const g of groups.values()) g.tools.sort((a, b) => byName(toolTitle(a), toolTitle(b)));
  return [...groups.values()].sort((a, b) => a.order - b.order || byName(a.name, b.name));
}

const serialKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** The tool with this serial, sticker number or printed link. */
export function toolByCode(code, tools = []) {
  const m = /#\/toolbox\/tool\/([^/?#\s]+)/.exec(String(code || ''));
  if (m) { let id = m[1]; try { id = decodeURIComponent(id); } catch { /* as printed */ } return tools.find((t) => t.id === id) || null; }
  const k = serialKey(code);
  if (k.length < 3) return null;
  return tools.find((t) => serialKey(t.serial) === k) || tools.find((t) => t.tag && serialKey(t.tag) === k) || null;
}
/** Another tool already has this serial (a second scan of the same label). */
export const sameSerial = (serial, tools = [], exceptId = null) => (serialKey(serial).length >= 4 ? tools.find((t) => t.id !== exceptId && serialKey(t.serial) === serialKey(serial)) || null : null);
export const toolPath = (id) => `#/toolbox/tool/${encodeURIComponent(id)}`;

// ---- adding tools ------------------------------------------------------------------------------------------

const SERIAL_WORD = /(?:^|[^A-Z])(?:S\s*\/\s*N|S\.N\.?|SN|SER(?:IAL)?)\.?(?:\s*(?:NO|NUM(?:BER)?|N°|#))?\s*[.:#]*\s*/i;
const MODEL_WORD = /(?:^|[^A-Z])(?:CAT(?:ALOG(?:UE)?)?|MODEL|MOD|MODÈLE|REF|TYPE)\.?(?:\s*(?:NO|NUM(?:BER)?|N°|#))?\s*[.:#]*\s*/i;
const looksSerial = (s) => { const k = serialKey(s); return k.length >= 5 && k.length <= 30 && (k.match(/\d/g) || []).length >= 3; };
const RATING = /^(?:\d{1,5}(?:\.\d+)?\s*(?:V|VAC|VDC|A|AMP|AMPS|W|HZ|RPM|MM|CM|IN|LBS?|KG|AH|WH|MAH|PSI|FT|DB)|IP\d{2}|(?:19|20)\d{2}[-/](?:0[1-9]|1[0-2])(?:[-/]\d{2})?|(?:0[1-9]|1[0-2])[-/](?:19|20)\d{2})$/i;
/** "K42 AD 2210345 120V": a serial some plates space out, up to the first word that isn't part of it. */
function serialRun(s) {
  const out = [], words = s.split(/\s+/);
  for (let i = 0; i < words.length && out.length < 5; i++) {
    const w = words[i].replace(/[,;]+$/, '');
    const digits = /\d/.test(w) && !RATING.test(w), short = i > 0 && /^[A-Z]{1,3}$/.test(w) && /\d/.test(words[i + 1] || '') && !RATING.test(words[i + 1]);
    if (!/^[A-Z0-9-]+$/i.test(w) || !(digits || short || (i === 0 && /^[A-Z]{1,4}$/.test(w) && /\d/.test(words[1] || '')))) break;
    out.push(w);
  }
  return out.join(' ');
}
const CATEGORY_WORDS = [[/batter|charger/i, 'Batteries and chargers'], [/ladder|scaffold|plank/i, 'Ladders and scaffold'], [/laser|level(?!er)/i, 'Lasers and levels'], [/meter|tester|megger|detector|thermal|imager/i, 'Testers and meters'], [/bender|fish ?tape|puller/i, 'Benders and fish tapes'], [/harness|lanyard|hard ?hat|respirator/i, 'Safety gear'], [/plier|screwdriver|cutter|wrench|hammer(?! ?drill)|knife|crimp|stripper|socket set/i, 'Hand tools'], [/drill|impact|saw|grinder|driver|sander|router|vac|nailer|planer|light|radio|compressor|generator|heater|fan|band ?saw|hole ?hawg|press/i, 'Power tools']];
export const categoryFor = (name) => CATEGORY_WORDS.find(([re]) => re.test(String(name || '')))?.[1] || 'Other';

/**
 * A list typed in the phone's notes, one tool a line, as tools to look over: "Milwaukee impact 2853-20
 * SN J47AD2154". Tabs or commas split columns; a maker, a serial and a model are picked out of the
 * rest. Headings (ending in ":") become the category or home of what follows.
 */
export function readToolList(input) {
  const out = [];
  let home = '';
  for (const raw of String(input || '').split(/\r?\n/)) {
    let line = raw.replace(/^[\s\-*•·–—[\]x✓✔◦]+(?=\S)/i, (m) => (/x/i.test(m) && !/[[\]]/.test(m) ? m.replace(/[^x]/gi, '') : '')).replace(/^\d{1,3}[.)]\s+/, '').trim();
    if (!line) continue;
    if (/^[^,\t]{1,40}:$/.test(line)) { home = line.slice(0, -1).trim(); continue; }
    let serial = '', model = '';
    const sm = SERIAL_WORD.exec(line);
    if (sm) {
      const rest = line.slice(sm.index + sm[0].length), v = /^[A-Z0-9][A-Z0-9-]*/i.exec(rest)?.[0] || '';
      if (looksSerial(v)) { serial = v; line = `${line.slice(0, sm.index)} ${rest.slice(v.length)}`; }
    }
    const cells = line.split(/\t|,|;|\s\|\s/).map((c) => c.trim()).filter(Boolean);
    if (!serial && cells.length > 1) { const i = cells.map((c, n) => n > 0 && !/\s/.test(c) && looksSerial(c) && serialKey(c).length >= 7 && !RATING.test(c)).lastIndexOf(true); if (i > 0) [serial] = cells.splice(i, 1); }
    let name = cells.join(' ').replace(/\s+/g, ' ').trim();
    const make = makeIn(name);
    const mm = name.split(' ').find((w) => /\d/.test(w) && /^[A-Z]{0,5}\d[A-Z0-9]*(?:-[A-Z0-9]+)+$|^[A-Z]{2,5}\d{2,5}[A-Z0-9]*$/i.test(w) && !RATING.test(w));
    if (mm) { model = mm; name = name.replace(mm, ' '); }
    if (make && name.split(/\s+/).filter(Boolean).length > make.split(/[\s-]/).length) name = name.replace(new RegExp(`\\b${make.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w)`, 'i'), ' ');
    name = name.replace(/[\s,;:()-]+$/g, '').replace(/^[\s,;:()-]+/g, '').replace(/\s+/g, ' ');
    if (!name) name = [make, model].filter(Boolean).join(' ');
    if (!name && !serial) continue;
    out.push({ name: text(name ? name[0].toUpperCase() + name.slice(1) : 'Tool', 120), make: make, model: text(model, 60), serial: text(serial.toUpperCase(), 60), category: categoryFor(name), home: text(home, 80) });
    if (out.length >= 500) break;
  }
  return out;
}

/** The tool a line on a supplier's invoice is, with the proof of purchase its warranty needs. */
export function toolFromLine(line, { bill = {}, vendorId = null } = {}) {
  const name = lineName(line);
  const qty = Math.abs(Number(line?.qty) || 1);
  return { name: text(name, 120), make: makeIn(name), model: text(line?.mfrNo || line?.partNo, 60), category: categoryFor(name), purchaseDate: bill.date || null, priceCents: Math.round(Math.abs(Number(line?.amountCents) || 0) / (qty || 1)), vendorId, invoiceNumber: text(bill.number, 60) || null, billId: bill.id || null };
}

/**
 * What a photo of a rating plate says: `lines` are the printed words, `codes` the barcodes
 * ({ value, format }). Returns { serial, model, make, serials, upc }: the best guess first, others to pick from.
 */
export function readToolLabel({ lines = [], codes = [] } = {}) {
  const rows = lines.map((l) => text(l, 200)).filter(Boolean);
  const all = rows.join('\n');
  let model = '';
  const scored = new Map();
  const add = (v, score) => {
    const s = String(v || '').trim().replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '').toUpperCase();
    if (!looksSerial(s) || RATING.test(s)) return;
    const k = serialKey(s), was = scored.get(k);
    if (was) { was.score += score; if (was.value.length > s.length) was.value = s; } else scored.set(k, { value: s, score });
  };
  const after = (re, i) => {
    const m = re.exec(rows[i]);
    if (!m) return null;
    const rest = rows[i].slice(m.index + m[0].length).trim();
    return rest || rows[i + 1] || '';
  };
  rows.forEach((row, i) => {
    const s = after(SERIAL_WORD, i);
    if (s) add(serialRun(s), 10);
    const m = after(MODEL_WORD, i);
    if (m && !model) { const v = /^[A-Z0-9][A-Z0-9./-]{2,24}/i.exec(m)?.[0] || ''; if (/\d/.test(v) && !RATING.test(v)) model = v.toUpperCase().replace(/[./-]+$/, ''); }
  });
  let upc = '';
  for (const c of codes) {
    const v = String(c?.value || '').trim(), f = String(c?.format || '').toLowerCase();
    if (/^\d{8}$|^\d{12,14}$/.test(v) && (/ean|upc|itf|gtin/.test(f) || !f)) { upc ||= v; continue; }
    if (/^https?:/i.test(v)) { const q = /[?&/](?:sn|serial|s)[=/]([A-Z0-9-]{5,30})/i.exec(v); if (q) add(q[1], 6); continue; }
    if (!/\s/.test(v)) add(v, 7);
  }
  for (const w of all.split(/\s+/)) if (/[A-Z]/i.test(w) && serialKey(w).length >= 8) add(w, 1);
  const mk = serialKey(model);
  const serials = [...scored.values()].filter((x) => serialKey(x.value) !== mk && serialKey(x.value) !== upc).sort((a, b) => b.score - a.score).map((x) => x.value).slice(0, 6);
  const make = makeIn(all) || makeIn(all.replace(/\n/g, ' '));
  return { serial: serials[0] || '', serials, model, make: make, upc };
}

// ---- lists out -----------------------------------------------------------------------------------------------

export const TOOL_CSV = ['Tool', 'Make', 'Model', 'Serial number', 'Category', 'Where', 'Bought', 'From', 'Invoice', 'Paid', 'Warranty ends', 'Notes'];
export const toolCsvRow = (t, { vendorName = () => '', money = true, ...names } = {}) => [t.name || '', t.make || '', t.model || '', t.serial || '', t.category || '', whereIs(t, names), t.purchaseDate || '', vendorName(t.vendorId) || t.boughtFrom || '', t.invoiceNumber || '', money && Number.isInteger(t.priceCents) ? (t.priceCents / 100).toFixed(2) : '', t.warrantyEnd || '', t.notes || ''];
export const toolsWorth = (tools = []) => tools.filter((t) => statusOf(t) !== 'sold').reduce((s, t) => s + (Number.isInteger(t.priceCents) ? t.priceCents : 0), 0);
