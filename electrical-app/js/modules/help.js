// Help (#/help): Fishtape's help center. Search, categories and articles written by Fishtape
// HQ (GET /api/v1/help/articles), rendered with the app's safe Markdown renderer, and a
// "Contact support" form (POST /api/v1/support/requests). Needs a connection; demo mode shows
// how to reach support instead.
//   #/help            categories and articles
//   #/help/<slug>     one article
//   #/help/contact    the support form (POST /api/v1/support/requests; HQ files it in the Support mailbox)
import { renderMarkdown } from '../lib/markdown.js';
import { api, session } from '../session.js';

let lastPage = '';
// Remember where the person was before opening Help, so a support request says which screen.
addEventListener('hashchange', (e) => {
  try {
    const prev = new URL(e.oldURL).hash;
    if (prev && !prev.startsWith('#/help')) lastPage = prev.split('?')[0].slice(0, 200);
  } catch { /* old browsers */ }
});

const MAX_SHOT = 5 * 1024 * 1024; // the API's limit (server/src/email/support.js)
let cache = null; // { categories, data, support, at }

async function loadIndex() {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache;
  const r = await api.get('/api/v1/help/articles');
  cache = { ...r, at: Date.now() };
  return cache;
}

export default {
  id: 'help',
  title: 'Help',
  icon: 'info',
  group: 'admin',
  perm: 'dashboard',
  render(root, { ui, params, nav, app }) {
    const { h } = ui;
    const signedIn = Boolean(app?.session?.me || session.me);
    const view = params[0] === 'contact' ? 'contact' : params[0] ? 'article' : 'index';
    const body = h('div', { class: 'help' });
    const back = view === 'index' ? null : { href: '#/help', label: 'Help' };
    let term = '';
    let onSearch = null;
    const search = view === 'index' ? ui.searchField({ placeholder: 'Search help', label: 'Search help', onInput: (v) => { term = v; onSearch?.(v); } }) : null;
    const contactBar = view === 'contact' ? null : ui.actionBar({ label: 'Contact support', icon: 'mail', onClick: () => nav('help/contact') });
    root.append(ui.page({ title: view === 'contact' ? 'Contact support' : 'Help', subtitle: view === 'index' ? 'How-to guides from the Fishtape team' : null, back, search, className: 'is-reading help-page' }, body, contactBar));
    let alive = true;

    const offline = (e) => {
      ui.clear(body);
      const demo = !signedIn;
      if (search) search.hidden = true;
      body.append(ui.empty({
        icon: demo ? 'info' : 'alert',
        title: demo ? 'Help needs your Fishtape account' : 'Help is not available right now',
        text: demo ? 'Sign in to read the help center and contact support. In the demo, email support@inbox.fishtapehq.com.' : `${e?.message || 'No connection.'} Try again when you are back online.`,
        action: demo ? ui.button('Sign in', { variant: 'primary', onClick: () => nav('account') }) : ui.button('Try again', { onClick: () => { cache = null; nav(location.hash.slice(2) || 'help'); } }),
      }));
    };

    // ---- index ----------------------------------------------------------------------
    async function index() {
      body.append(ui.listGroup({}, ui.listRow({ title: 'Loading help…' })));
      let idx;
      try { idx = await loadIndex(); } catch (e) { if (alive) offline(e); return; }
      if (!alive) return;
      let cat = '';
      let hits = null;
      let timer = null;
      const listHost = h('div');
      const chips = h('div', { class: 'help-chips' });
      const drawChips = () => {
        ui.clear(chips).append(ui.tabs([{ id: '', label: 'All' }, ...idx.categories.map((c) => ({ id: c.id, label: c.name }))], cat, (id) => { cat = id; hits = null; drawChips(); draw(); }));
      };
      const row = (a) => ui.listRow({ title: a.title, subtitle: a.snippet || a.summary || null, href: `#/help/${a.slug}`, multiline: true, dataset: { article: a.slug } });
      function draw() {
        ui.clear(listHost);
        const q = term.trim().toLowerCase();
        let rows = hits || idx.data.filter((a) => (!cat || a.categoryId === cat) && (!q || `${a.title} ${a.summary}`.toLowerCase().includes(q)));
        if (hits && cat) rows = rows.filter((a) => a.categoryId === cat);
        if (!rows.length) {
          listHost.append(ui.empty({ icon: 'search', title: 'Nothing found', text: 'Try other words, or ask us.', action: ui.button('Contact support', { onClick: () => nav('help/contact') }) }));
          return;
        }
        if (q || cat) { listHost.append(ui.listGroup({ header: `${rows.length} article${rows.length === 1 ? '' : 's'}` }, rows.map(row))); return; }
        for (const c of idx.categories) {
          const mine = rows.filter((a) => a.categoryId === c.id);
          if (mine.length) listHost.append(ui.listGroup({ header: c.name }, mine.map(row)));
        }
        const loose = rows.filter((a) => !idx.categories.some((c) => c.id === a.categoryId));
        if (loose.length) listHost.append(ui.listGroup({ header: 'More' }, loose.map(row)));
      }
      onSearch = (v) => {
        hits = null; draw();
        clearTimeout(timer);
        if (v.trim().length >= 3) {
          timer = setTimeout(async () => {
            try { const r = await api.post('/api/v1/help/search', { q: v.trim() }); if (alive && term === v) { hits = r.data; draw(); } } catch { /* the local filter stands */ }
          }, 350);
        }
      };
      ui.clear(body);
      body.append(chips, listHost,
        ui.listGroup({ footer: `Send us a message from here, or email ${idx.support?.email || 'support'}. We usually reply within one business day.` },
          ui.listRow({ icon: 'mail', tone: 'blue', title: 'Can’t find it? Contact support', href: '#/help/contact' })));
      drawChips();
      draw();
    }

    // ---- article --------------------------------------------------------------------
    async function article(slug) {
      body.append(ui.listGroup({}, ui.listRow({ title: 'Loading…' })));
      let a;
      try { a = await api.get(`/api/v1/help/articles/${encodeURIComponent(slug)}`); } catch (e) {
        if (!alive) return;
        if (e.status === 404) {
          ui.clear(body);
          body.append(ui.empty({ icon: 'search', title: 'No such article', text: 'It may have moved.', action: ui.button('All help', { onClick: () => nav('help') }) }));
          return;
        }
        offline(e);
        return;
      }
      if (!alive) return;
      document.title = `${a.title} · Help`;
      const content = h('div', { class: 'help-article' });
      // renderMarkdown escapes every piece of text and emits only a fixed set of tags and safe URLs.
      content.innerHTML = renderMarkdown(a.body, { origin: location.origin });
      ui.clear(body);
      body.append(
        h('article', { class: 'help-article-card' },
          a.categoryName ? h('div', { class: 'help-card-cat' }, a.categoryName) : null,
          h('h2', { class: 'help-title' }, a.title),
          a.summary ? h('p', { class: 'help-summary' }, a.summary) : null,
          content,
          h('p', { class: 'muted help-updated' }, `Updated ${ui.fmtDate(a.updatedAt)}`)),
        ui.listGroup({ footer: 'Tell us what you were trying to do.' },
          ui.listRow({ icon: 'mail', tone: 'blue', title: 'Still stuck? Contact support', href: '#/help/contact' }),
          ui.listRow({ icon: 'book', tone: 'gray', title: 'All help', href: '#/help' })));
    }

    // ---- contact --------------------------------------------------------------------
    function contact() {
      const supportEmail = cache?.support?.email || 'support@inbox.fishtapehq.com';
      if (!signedIn) { offline(); return; }
      let shot = null;
      const status = h('div', { role: 'status', 'aria-live': 'polite' });
      const subject = h('input', { name: 'subject', required: true, maxlength: 150, placeholder: 'e.g. Scale is off on sheet E2' });
      const category = h('select', { name: 'category' }, [['question', 'A question'], ['problem', 'Something is not working'], ['billing', 'Billing'], ['idea', 'An idea'], ['other', 'Something else']]
        .map(([v, l]) => h('option', { value: v }, l)));
      const message = h('textarea', { name: 'message', required: true, rows: 7, maxlength: 10000, placeholder: 'What were you doing, what did you expect, and what happened?' });
      const shotRow = ui.listRow({ icon: 'image', tone: 'purple', title: 'Attach a screenshot', subtitle: 'No screenshot', chevron: false, onClick: async () => {
        const f = await ui.pickFile('image/png,image/jpeg,image/webp');
        if (!f) return;
        if (f.size > MAX_SHOT) { ui.toast('Pick an image under 5 MB', 'error'); return; }
        shot = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
        shotRow.querySelector('.ios-row-sub').textContent = f.name;
      } });
      let sending = false;
      const form = h('form', { class: 'help-form', onSubmit: (e) => { e.preventDefault(); send(); } },
        h('div', { class: 'form-grid' },
          h('label', { class: 'field span-2' }, h('span', null, 'What is it about?'), category),
          h('label', { class: 'field span-2' }, h('span', null, 'Subject *'), subject),
          h('label', { class: 'field span-2' }, h('span', null, 'Message *'), message)),
        h('button', { type: 'submit', hidden: true }));
      const sendBar = ui.actionBar({ label: 'Send', icon: 'send', onClick: () => send() });
      async function send() {
        if (sending) return;
        if (!form.reportValidity() || !subject.value.trim() || !message.value.trim()) return;
        sending = true;
        sendBar.querySelector('.btn').disabled = true;
        ui.clear(status);
        try {
          const r = await api.post('/api/v1/support/requests', {
            subject: subject.value.trim(), message: message.value.trim(), category: category.value, page: lastPage || '#/help', ...(shot ? { screenshot: shot } : {}),
          });
          ui.clear(body);
          body.append(ui.empty({
            icon: 'check', title: 'Message sent',
            text: `Your reference is ${r?.reference || 'on its way'}.${r?.confirmationEmailed ? ' We emailed you a copy.' : ''} We usually reply by email within one business day.`,
            action: ui.button('Back to help', { onClick: () => nav('help') }),
          }));
          ui.toast('Message sent', 'success');
        } catch (err) {
          sending = false;
          sendBar.querySelector('.btn').disabled = false;
          status.append(h('div', { class: 'help-error' }, ui.icon('alert', 18), h('div', null,
            h('strong', null, 'Your message wasn’t sent.'),
            h('div', null, `${err.message} You can also email `, h('a', { href: `mailto:${supportEmail}?subject=${encodeURIComponent(subject.value.trim())}` }, supportEmail), '.'))));
        }
      }
      ui.clear(body);
      body.append(
        ui.listGroup({ header: 'Your message', className: 'adm-form-group' }, h('div', { class: 'adm-form' }, form)),
        ui.listGroup({ footer: `We’ll see your name, company and the screen you came from${lastPage ? ` (${lastPage})` : ''}. Don’t include passwords or card numbers.` }, shotRow),
        status,
        sendBar);
      setTimeout(() => subject.focus(), 30);
    }

    if (view === 'contact') contact();
    else if (view === 'article') article(params[0]);
    else index();
    return () => { alive = false; };
  },
};
