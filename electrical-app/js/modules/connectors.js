// Connected apps (#/mcp, the id of its plan feature): Claude, ChatGPT and other MCP clients people signed in to with their own
// Fishtape login. See what each may do and when it was last used, disconnect it, and the address and steps
// to add one. Everyone manages their own; owners and admins also see and can end everyone else's.
// Server: server/src/routes/v1/connectors.js. How it works: docs/ai/connectors.md.
import { CONNECT_GUIDES, agoText, connectionLine, splitConnections, trustOf } from '../lib/connectors.js';

const LINK = '<path d="M9 7V3M15 7V3"/><path d="M6 7h12v4a6 6 0 01-12 0z"/><path d="M12 17v4"/>';

async function copy(ui, text) {
  try { await navigator.clipboard.writeText(text); ui.toast('Address copied', 'success'); } catch { ui.toast('Copy blocked by the browser. Select the address and copy it.', 'error', 4000); }
}

/** The address with a copy button: the one thing every app asks for. */
function addressCard(ui, url) {
  const { h } = ui;
  return h('div', { class: 'conn-address' }, h('code', null, url.replace(/\/api\/mcp$/, ''), h('wbr'), url.endsWith('/api/mcp') ? '/api/mcp' : ''), ui.button('Copy', { variant: 'secondary', icon: 'copy', onClick: () => copy(ui, url) }));
}

function guideSheet(ui, id, url) {
  const { h } = ui;
  const g = CONNECT_GUIDES[id];
  const link = g.link ? ui.button(g.link.label, { variant: 'secondary', icon: 'link', href: g.link.href }) : null;
  if (link) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
  const s = ui.openSheet({
    title: g.title,
    body: h('div', { class: 'stack conn-guide' }, addressCard(ui, url), h('ol', null, g.steps.map((x) => h('li', null, x))), h('p', { class: 'muted' }, g.note), link),
    actions: [h('span', { class: 'grow' }), ui.button('Done', { variant: 'primary', onClick: () => s.close() })],
  });
}

export default {
  id: 'mcp', // the FEATURE_PLAN key the server checks too, so screen and server never disagree
  title: 'Connected apps',
  icon: LINK,
  group: 'admin',
  hidden: true, // reached from Account, Settings, Integrations and Developer
  render(root, ctx) {
    const { ui, auth } = ctx;
    const { h } = ui;
    let alive = true;
    let url = `${location.origin}/api/mcp`;
    const list = h('div', { class: 'conn-list', 'aria-live': 'polite' });
    const address = h('div', null, addressCard(ui, url));
    const guide = (id, icon, tone, subtitle) => ui.listRow({ icon, tone, title: CONNECT_GUIDES[id].title, subtitle, onClick: () => guideSheet(ui, id, url), dataset: { guide: id } });

    root.append(ui.page({ title: 'Connected apps', subtitle: 'Let Claude, ChatGPT or another assistant work with your company’s data, as you', back: { href: '#/account', label: 'Account' }, className: 'is-reading conn-page' },
      list,
      h('section', { class: 'ios-group', 'aria-label': 'Add an app' },
        h('div', { class: 'ios-group-header' }, h('h2', null, 'Add an app')), address,
        h('div', { class: 'ios-list', role: 'list' },
          guide('claude', LINK, 'orange', 'Web, phone or computer'),
          guide('chatgpt', LINK, 'green', 'Set up on the web'),
          guide('other', 'link', 'gray', 'Anything that uses remote MCP')),
        h('p', { class: 'ios-group-footer' }, 'Copy this address into the app. It asks you to sign in to Fishtape and lets you pick read only, or read and write. An app never gets more than your own role, and can never delete, take payments or send anything.'))));

    const message = (icon, title, text, action) => { ui.clear(list).append(ui.empty({ icon, title, text, action, compact: true })); };

    function details(c) {
      const t = trustOf({ known: true, local: ['localhost', '127.0.0.1', '[::1]'].includes(c.redirectHost), name: c.name, redirectHost: c.redirectHost });
      const row = (title, value) => ui.listRow({ title, value });
      const s = ui.openSheet({
        title: c.name, subtitle: c.mine ? 'Connected by you' : `Connected by ${c.person}`,
        body: h('div', { class: 'stack' },
          ui.listGroup({ footer: c.access === 'write' ? 'To make it read only, disconnect it and add it again.' : 'To let it make changes, disconnect it and add it again with read and write.' },
            row('Access', c.access === 'write' ? 'Read and write' : 'Read only'), row('Signs in through', t.host), row('Connected', ui.fmtDate(c.connectedAt)), row('Last used', c.lastUsedAt ? agoText(c.lastUsedAt) : 'Not yet'),
            row('Ends if not used by', ui.fmtDate(c.expiresAt))),
          ui.listGroup({ footer: 'It stops working at once. What it added or changed stays.' }, ui.listRow({ title: `Disconnect ${c.name}`, danger: true, dataset: { act: 'disconnect' }, onClick: () => disconnect(c, s) }))),
        actions: [h('span', { class: 'grow' }), ui.button('Done', { variant: 'primary', onClick: () => s.close() })],
      });
    }

    async function disconnect(c, sheet) {
      const whose = c.mine ? '' : ` for ${c.person}`;
      if (!await ui.confirmDialog(`${c.name} loses access${whose} right away. You can connect it again any time.`, { title: `Disconnect ${c.name}?`, okLabel: 'Disconnect' })) return;
      const { api } = await import('../session.js');
      try { await api.del(`/api/v1/connectors/${c.id}`); ui.toast(`${c.name} disconnected`, 'success'); } catch (e) {
        if (e.status !== 404) { ui.toast(e.code === 'offline' ? 'You are offline. It is still connected.' : e.message, 'error', 4000); return; }
      }
      sheet.close();
      load();
    }

    const item = (c) => ui.listRow({ icon: LINK, tone: c.access === 'write' ? 'amber' : 'blue', title: c.name, subtitle: connectionLine(c), multiline: true, onClick: () => details(c), dataset: { connection: c.id } });

    async function load() {
      if (!auth.synced) return message('link', 'Sign in to connect an app', 'Apps connect to a company on the server. The demo on this device has none.');
      let r;
      try {
        const { api } = await import('../session.js');
        r = await api.get('/api/v1/connectors');
      } catch (e) {
        if (alive) message('alert', e.code === 'offline' ? 'You are offline' : 'Connected apps could not be loaded', e.code === 'offline' ? 'This screen needs a connection.' : e.message, e.status === 403 ? null : ui.button('Try again', { variant: 'secondary', onClick: load }));
        return;
      }
      if (!alive) return;
      if (r.url !== url) { url = r.url; ui.clear(address).append(addressCard(ui, url)); }
      const { mine, others } = splitConnections(r.data);
      ui.clear(list);
      if (mine.length) list.append(ui.listGroup({ header: 'Your apps' }, mine.map(item)));
      else list.append(ui.empty({ icon: 'link', title: 'No apps connected', text: 'Add Claude or ChatGPT below, then ask it things like “Which jobs are on this week?”', compact: true }));
      for (const o of others) list.append(ui.listGroup({ header: o.person, footer: o === others.at(-1) ? 'Owners and admins see everyone’s connected apps.' : null }, o.items.map(item)));
    }

    list.append(ui.listGroup({ header: 'Your apps' }, ui.listRow({ title: 'Loading…' })));
    load();
    return () => { alive = false; };
  },
};
