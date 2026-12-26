// How a company's email to its customer looks: the company's logo, what this is, the number that
// matters, the details in tables, and how to reach them. Used by integrations/outbox.js for everything
// but sales follow-ups, which read better as a plain note from a person.
//
// A message may carry `view` (email/customer-views.js builds it); without one its text is set in the
// same page. The view is stored on the outbox record, which a signed-in office can write, so nothing in
// it is trusted: every value is escaped and cut to length, and only https links become links.
//
// Mail programs: tables and inline styles (Outlook has no flex or grid), system fonts, no web pictures.
// The logo travels inside the message (cid:), because Gmail drops data: pictures.

const INK = '#1c1b19', MUTED = '#5f5a51', LINE = '#e2ded5', PAGE = '#f3f1ec', PANEL = '#f8f6f2', ALERT = '#a3271c';
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
export const LOGO_CID = 'company-logo';
const LOGO_BOX = { w: 220, h: 64 };
const MAX_ROWS = 150;

const str = (v, max = 2000) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '');
const arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Escaped, line breaks kept, https links clickable, a phone number kept on one line. */
const rich = (v) => esc(v).replace(/https:\/\/[^\s<>"']+/g, (u) => `<a href="${u}" style="color:${INK};word-break:break-all">${u}</a>`).replace(/(^|[\s(])(\d{3}-\d{3}-\d{4})(?=[\s.,)]|$)/g, '$1<span style="white-space:nowrap">$2</span>').replace(/\r?\n/g, '<br>\n');

/** Width and height of a PNG, GIF or JPEG, or null. */
function pictureSize(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 10 && b.toString('latin1', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b.length > 4 && b.readUInt16BE(0) === 0xffd8) {
    for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

/** The logo saved in Settings as an inline attachment with the size to show it at, or null. */
export function logoAttachment(company) {
  const m = /^data:image\/(png|jpeg|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof company?.logo === 'string' ? company.logo : '');
  if (!m) return null;
  const size = pictureSize(Buffer.from(m[2], 'base64'));
  if (!size?.w || !size.h) return null;
  const k = Math.min(1, LOGO_BOX.w / size.w, LOGO_BOX.h / size.h);
  return {
    width: Math.max(1, Math.round(size.w * k)), height: Math.max(1, Math.round(size.h * k)),
    attachment: { content: m[2], filename: `logo.${m[1] === 'jpeg' ? 'jpg' : m[1]}`, type: `image/${m[1]}`, disposition: 'inline', contentId: LOGO_CID },
  };
}

const row = (html, pad = '0 32px 24px') => `<tr><td class="px" style="padding:${pad}">${html}</td></tr>\n`;
const heading = (t) => `<h2 style="margin:0 0 8px;font-size:16px;line-height:22px;font-weight:700;color:${INK}">${esc(t)}</h2>`;
const TABLE = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';

function panelHtml(p) {
  const value = str(p?.value, 120);
  if (!value) return '';
  const alert = p.alert === true, note = str(p.note, 300);
  return row(`<table ${TABLE} style="background:${PANEL};border-radius:8px"><tr><td bgcolor="${PANEL}" style="padding:18px 20px;border-radius:8px">
<div style="font-size:14px;line-height:20px;color:${MUTED}">${esc(str(p.label, 120))}</div>
<div class="big" style="font-size:30px;line-height:38px;font-weight:700;letter-spacing:-0.02em;color:${INK}">${esc(value)}</div>
${note ? `<div style="font-size:14px;line-height:20px;color:${alert ? ALERT : MUTED};${alert ? 'font-weight:600' : ''}">${esc(note)}</div>` : ''}</td></tr></table>`);
}

function buttonHtml(b) {
  const url = str(b?.url, 2000), label = str(b?.label, 60);
  if (!label || !/^https:\/\/[^\s<>"']+$/.test(url)) return '';
  return row(`<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${INK}" style="border-radius:8px"><a href="${esc(url)}" style="display:inline-block;padding:13px 26px;font-size:16px;line-height:22px;font-weight:600;color:#ffffff;text-decoration:none">${esc(label)}</a></td></tr></table>`);
}

function factsHtml(facts) {
  const list = arr(facts, 20).filter((f) => Array.isArray(f) && str(f[0]) && str(f[1]));
  if (!list.length) return '';
  return row(`<table ${TABLE}>${list.map(([k, v]) => `<tr><td valign="top" width="130" style="padding:4px 12px 4px 0;font-size:15px;line-height:22px;color:${MUTED}">${esc(str(k, 80))}</td><td valign="top" style="padding:4px 0;font-size:15px;line-height:22px;color:${INK}">${esc(str(v, 500))}</td></tr>`).join('')}</table>`);
}

function tableHtml(t) {
  const cols = arr(t?.columns, 6), rows = arr(t?.rows, MAX_ROWS).filter(Array.isArray);
  if (!cols.length || !rows.length) return '';
  const side = (i) => `${i ? 'padding-left:10px;' : ''}${cols[i]?.right ? 'text-align:right;white-space:nowrap;' : ''}`;
  const head = cols.some((c) => str(c?.label)) ? `<tr>${cols.map((c, i) => `<th scope="col" align="${c?.right ? 'right' : 'left'}" style="padding:0 0 7px;${side(i)}font-size:13px;line-height:18px;font-weight:600;color:${MUTED};border-bottom:1px solid ${INK}">${esc(str(c?.label, 60))}</th>`).join('')}</tr>` : '';
  const line = (r, bold) => `<tr>${cols.map((c, i) => `<td class="c" valign="top" align="${c?.right ? 'right' : 'left'}" style="padding:9px 0;${side(i)}border-bottom:${bold ? 0 : `1px solid ${LINE}`};${bold ? 'font-weight:700' : ''}">${esc(str(r[i], 500))}</td>`).join('')}</tr>`;
  return row(`${str(t.title) ? heading(str(t.title, 120)) : ''}<table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;font-size:14px;line-height:20px;color:${INK};font-variant-numeric:tabular-nums">${head}${rows.map((r) => line(r)).join('\n')}${Array.isArray(t.foot) ? line(t.foot, true) : ''}</table>`);
}

const sectionHtml = (s) => (str(s?.text) || str(s?.lead) ? row(`${str(s.title) ? heading(str(s.title, 120)) : ''}${str(s.lead) ? `<p style="margin:0 0 2px;font-size:15px;line-height:22px;font-weight:600;color:${INK}">${esc(str(s.lead, 500))}</p>` : ''}${str(s.text) ? `<p style="margin:0;font-size:15px;line-height:22px;color:${s.quiet ? MUTED : INK}">${rich(str(s.text, 8000))}</p>` : ''}`) : '');

function footerHtml(company, view) {
  const contact = [company?.phone, company?.email].map((x) => str(x, 200)).filter(Boolean).join(' · ');
  const nums = [view?.taxNumber && company?.gstHstNo ? `GST/HST No. ${str(company.gstHstNo, 40)}` : '', company?.licenceNo ? `Licence ${str(company.licenceNo, 60)}` : ''].filter(Boolean).join(' · ');
  const lines = [str(company?.address, 300), contact, nums].filter(Boolean);
  return `<strong style="color:${INK}">${esc(str(company?.name, 200) || 'Your contractor')}</strong>${lines.map((l) => `<br>\n${esc(l)}`).join('')}`;
}

/**
 * The whole message as HTML.
 * @param {{ company?: object, view?: object|null, text?: string, subject?: string, logo?: ReturnType<typeof logoAttachment> }} m
 */
export function customerEmailHtml({ company = {}, view = null, text = '', subject = '', logo = null }) {
  const v = view && typeof view === 'object' && !Array.isArray(view) ? view : null;
  const name = str(company?.name, 200) || 'Your contractor';
  const brand = logo
    ? `<img src="cid:${LOGO_CID}" width="${logo.width}" height="${logo.height}" alt="${esc(name)}" style="display:block;border:0;font-size:20px;font-weight:700;color:${INK}">`
    : `<span style="font-size:20px;line-height:26px;font-weight:700;letter-spacing:-0.01em;color:${INK}">${esc(name)}</span>`;
  const intro = arr(v?.intro, 12).map((p) => str(p, 8000)).filter(Boolean);
  const parts = v ? [
    str(v.title) ? row(`<h1 class="h1" style="margin:0;font-size:24px;line-height:31px;font-weight:700;letter-spacing:-0.015em;color:${INK}">${esc(str(v.title, 300))}</h1>`, '0 32px 12px') : '',
    intro.length ? row(intro.map((p, i) => `<p style="margin:${i ? '12px' : '0'} 0 0;font-size:16px;line-height:24px;color:${INK}">${rich(p)}</p>`).join('\n')) : '',
    panelHtml(v.panel), buttonHtml(v.button), factsHtml(v.facts),
    ...arr(v.sections, 12).map((s) => (Array.isArray(s?.columns) ? tableHtml(s) : sectionHtml(s))),
    str(v.closing) ? row(`<p style="margin:0;font-size:15px;line-height:22px;color:${INK}">${rich(str(v.closing, 1000))}</p>`) : '',
  ] : [row(`<p style="margin:0;font-size:16px;line-height:24px;color:${INK}">${rich(text)}</p>`)];
  const preview = str(v?.preview, 200);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(str(subject, 300))}</title>
<style>@media (max-width:480px){.px{padding-left:20px!important;padding-right:20px!important}.outer{padding:0!important}.card{border-radius:0!important}.c{font-size:13px!important}.h1{font-size:22px!important;line-height:28px!important}}</style></head>
<body style="margin:0;padding:0;background:${PAGE};font-family:${FONT};-webkit-text-size-adjust:100%">
${preview ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(preview)}</div>` : ''}
<table ${TABLE} bgcolor="${PAGE}" style="background:${PAGE}"><tr><td class="outer" align="center" style="padding:28px 12px">
<table class="card" ${TABLE} bgcolor="#ffffff" style="max-width:600px;background:#ffffff;border-radius:12px;font-family:${FONT}">
<tr><td class="px" style="padding:26px 32px 22px"><table ${TABLE}><tr><td valign="middle">${brand}</td>${str(v?.label) ? `<td valign="middle" align="right" style="padding-left:16px;white-space:nowrap;font-size:14px;line-height:20px;color:${MUTED}">${esc(str(v.label, 80))}</td>` : ''}</tr></table></td></tr>
<tr><td class="px" style="padding:0 32px 24px"><div style="border-top:1px solid ${LINE};font-size:0;line-height:0">&nbsp;</div></td></tr>
${parts.join('')}<tr><td class="px" style="padding:18px 32px 26px;border-top:1px solid ${LINE};font-size:13px;line-height:20px;color:${MUTED}">${footerHtml(company, v)}</td></tr>
</table></td></tr></table></body></html>`;
}
