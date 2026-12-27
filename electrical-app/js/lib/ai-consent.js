// Asks each person before anything of theirs goes to an outside AI company: who gets it, what is sent,
// and why. One answer per AI company, saved with the person (PATCH /api/v1/me/prefs) and changed in
// Account. "Not now" sends nothing and asks again next time. A crew PIN on a shared iPad is asked
// every time the app opens, because the answer belongs to a person and not to the iPad.
import { api, session } from '../session.js';
import { privacyLink } from './privacy.js';

const CHAT = 'What you type to the assistant, the photos you attach, and the company records it looks up to answer you, such as customers, jobs, prices and hours';
const INVOICES = 'Supplier invoices you ask it to read';

/** The AI companies Fishtape can send to, and everything that may go to each. */
export const AI_COMPANIES = {
  anthropic: { name: 'Claude', by: 'Anthropic', pref: 'aiAnthropic', sends: [CHAT, INVOICES] },
  openai: { name: 'ChatGPT', by: 'OpenAI', pref: 'aiOpenai', sends: [INVOICES] },
  gemini: { name: 'Gemini', by: 'Google', pref: 'aiGemini', sends: [CHAT, 'The sound of a walkthrough video you ask it to write out, with the voices in it', INVOICES] },
};

const thisVisit = new Set();
const savesChoice = () => Boolean(session.me?.user) && session.me.session?.kind !== 'crew';

/** 'on' | 'off' | null (never asked) */
export function aiChoice(id) {
  if (!savesChoice()) return thisVisit.has(id) ? 'on' : null;
  return session.me.prefs?.[AI_COMPANIES[id]?.pref] || null;
}

export async function saveAiChoice(id, on) {
  if (!savesChoice()) { if (on) thisVisit.add(id); else thisVisit.delete(id); return; }
  const r = await api.patch('/api/v1/me/prefs', { [AI_COMPANIES[id].pref]: on ? 'on' : 'off' });
  session.me.prefs = r.prefs;
}

/**
 * True when this person allows sending to that AI company, asking them first if they haven't said so.
 * Call it right before anything is sent. An unknown company is never allowed.
 * @param {typeof import('../ui.js')} ui
 * @param {'anthropic'|'openai'|'gemini'} id
 * @returns {Promise<boolean>}
 */
export function askAi(ui, id) {
  const c = AI_COMPANIES[id];
  if (!c) return Promise.resolve(false);
  if (aiChoice(id) === 'on') return Promise.resolve(true);
  const { h } = ui;
  return new Promise((resolve) => {
    let allowed = false;
    const problem = h('p', { class: 'ai-ask-problem', role: 'alert' });
    const allow = ui.button('Allow', { variant: 'primary', onClick: async () => {
      allow.disabled = true;
      try { await saveAiChoice(id, true); allowed = true; s.close(); } catch (e) { allow.disabled = false; problem.textContent = e.message; }
    } });
    const s = ui.openSheet({
      title: `Send this to ${c.by}?`, dialog: true,
      body: h('div', { class: 'stack ai-ask-sheet', dataset: { aiAsk: id } },
        h('p', null, `This is answered by ${c.name}, an AI run by ${c.by}. ${c.by} is a separate company from Fishtape, and it may process what it gets outside Canada.`),
        h('p', null, 'If you allow it, this is sent when you use it:'),
        h('ul', null, c.sends.map((t) => h('li', null, t))),
        h('p', { class: 'muted' }, 'Nothing is sent until you allow it. You can change your answer in Account. ', privacyLink(ui)),
        problem),
      actions: [ui.button('Not now', { variant: 'ghost', onClick: () => s.close() }), allow],
      onClose: () => resolve(allowed),
    });
  });
}
