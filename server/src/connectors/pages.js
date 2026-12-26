// The HTML shells of the connect flow: the sign-in and consent page, the way back from Google or
// Microsoft sign-in, and the page for a request we can't trust enough to answer with a redirect.
// They hold no company data. electrical-app/js/connect.js draws the screen; sign-in is the app's own.
import { BRAND } from '../brand.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Only our own files, never inside a frame, no form posts: nothing on this page can be moved elsewhere. */
export const PAGE_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "connect-src 'self'",
  "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');

export function sendPage(reply, html, status = 200) {
  reply.code(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('content-security-policy', PAGE_CSP)
    .header('x-frame-options', 'DENY')
    .header('referrer-policy', 'no-referrer')
    .header('cache-control', 'no-store');
  return reply.send(html);
}

const page = ({ title, head = '', body, script = true }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
${head}<link rel="icon" href="/icons/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/css/tokens.css">
<link rel="stylesheet" href="/css/app.css">
<link rel="stylesheet" href="/css/account.css">
<link rel="stylesheet" href="/css/connect.css">
</head>
<body class="connect-page">
${body}
${script ? '<noscript><p class="connect-noscript">Turn on JavaScript to continue.</p></noscript>\n<script type="module" src="/js/connect.js"></script>\n' : ''}</body>
</html>
`;

/** The connect page. `data` reaches the script as JSON in a meta tag (no inline script). */
export const connectPage = (data) => page({
  title: `Connect ${data.app.name} to ${BRAND.name}`,
  head: `<meta name="ft-connect" content="${esc(JSON.stringify(data))}">\n`,
  body: '<div id="connect" class="gate" aria-busy="true"><p class="connect-loading" role="status">Loading…</p></div>',
});

/** Back from Google or Microsoft: the script returns to the page it started from. */
export const resumePage = () => page({
  title: `Connect to ${BRAND.name}`,
  head: '<meta name="ft-connect-resume" content="1">\n',
  body: '<div id="connect" class="gate" aria-busy="true"><p class="connect-loading" role="status">Loading…</p></div>',
});

/** A request we don't answer with a redirect. `back` adds a link the person can choose to follow. */
export const problemPage = ({ title, text, back }) => page({
  title, script: false,
  body: `<main class="gate"><div class="gate-card card">
<div class="gate-brand"><span class="gate-logo"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg></span><strong>${esc(BRAND.name)}</strong></div>
<h1>${esc(title)}</h1>
<p class="muted gate-sub">${esc(text)}</p>
<p class="muted">Nothing was connected and nothing was shared.</p>
${back ? `<a class="btn secondary lg wide" href="${esc(back.href)}" rel="noreferrer">Go back to ${esc(back.host)}</a>\n` : ''}</div></main>`,
});
