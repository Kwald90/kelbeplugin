// How people use the app, for HQ (docs/modules/activity.md). Writes go through usage_add(); reads need the HQ
// role. The telling (visits, time, where people get stuck) is electrical-app/js/lib/usage.js.
import { moduleOf, reach, screenName, visitsOf } from '../../../electrical-app/js/lib/usage.js';
import { iso } from './hq-common.js';

const visitRow = (r) => ({ id: r.id, tenantId: r.tenant_id, userId: r.user_id, startedAt: iso(r.started_at), lastAt: iso(r.last_at), device: r.device, native: r.native, can: r.can });
const eventRow = (r) => ({ visitId: r.visit_id, at: iso(r.at), kind: r.kind, screen: r.screen, detail: r.detail });
const auditRow = (r) => ({ at: iso(r.at), action: r.action, collection: r.collection, summary: r.summary });

/** Everybody seen in the last `days`, most recent first, and where people get stuck, over all companies. */
export async function usageOverview(c, days) {
  const visits = (await c.query('SELECT * FROM usage_visits WHERE last_at > now() - make_interval(days => $1) ORDER BY last_at DESC LIMIT 5000', [days])).rows.map(visitRow);
  const ids = visits.map((v) => v.id);
  const events = ids.length ? (await c.query('SELECT visit_id, at, kind, screen, detail FROM usage_events WHERE visit_id = ANY($1) ORDER BY visit_id, n', [ids])).rows.map(eventRow) : [];
  // The audit log too: what was saved, and people whose visits were never recorded (before this existed, or turned off).
  const audit = (await c.query(
    `SELECT tenant_id, actor_id AS user_id, at, action, collection FROM audit_events
      WHERE at > now() - make_interval(days => $1) AND tenant_id IS NOT NULL AND actor_type = 'user' ORDER BY at DESC LIMIT 50000`, [days])).rows;
  const eventsOf = Map.groupBy(events, (e) => e.visitId), parts = new Map();
  const part = (tenantId, userId) => { const k = `${tenantId}|${userId}`; if (!parts.has(k)) parts.set(k, { tenantId, userId, visits: [], audit: [] }); return parts.get(k); };
  for (const v of visits) part(v.tenantId, v.userId).visits.push(v);
  for (const a of audit) part(a.tenant_id, a.user_id).audit.push(auditRow(a));
  const people = new Map(), spots = new Map();
  for (const [k, p] of parts) {
    // The same telling as the person's own page, so the two never disagree.
    const reports = visitsOf(p.visits, p.visits.flatMap((v) => eventsOf.get(v.id) || []), p.audit);
    if (!reports.length) continue;
    people.set(k, {
      tenantId: p.tenantId, userId: p.userId, visits: reports.length, tracked: reports.some((r) => r.tracked), activeMs: reports.reduce((n, r) => n + (r.tracked ? r.activeMs : 0), 0),
      screens: new Set(reports.flatMap((r) => r.screens.map((s) => moduleOf(s.screen)))), stuck: reports.reduce((n, r) => n + r.stuck.length, 0),
      saves: reports.reduce((n, r) => n + r.saves, 0), lastAt: reports.map((r) => r.endedAt).sort().at(-1),
    });
    for (const s of reports.flatMap((r) => r.stuck)) {
      const text = s.kind === 'long' ? 'Stayed 5 minutes or more without pressing or saving anything' : s.text;
      const at = `${s.kind}|${s.screen}|${text}`, x = spots.get(at) || { kind: s.kind, screen: s.screen, name: screenName(s.screen), text, times: 0, people: new Set() };
      x.times += s.times; x.people.add(p.userId); spots.set(at, x);
    }
  }
  const list = [...people.values()];
  const names = list.length ? (await c.query(
    `SELECT m.tenant_id, m.user_id, m.role, u.display_name, u.prefs->>'usage' AS usage, t.name AS tenant_name
       FROM memberships m JOIN users u ON u.id = m.user_id JOIN tenants t ON t.id = m.tenant_id
      WHERE m.tenant_id = ANY($1::uuid[]) AND m.user_id::text = ANY($2::text[])`, [[...new Set(list.map((p) => p.tenantId))], [...new Set(list.map((p) => String(p.userId)))]])).rows : [];
  const who = new Map(names.map((n) => [`${n.tenant_id}|${n.user_id}`, n]));
  return {
    people: list.filter((p) => who.has(`${p.tenantId}|${p.userId}`)).map((p) => {
      const n = who.get(`${p.tenantId}|${p.userId}`);
      return { ...p, screens: p.screens.size, name: n.display_name, role: n.role, tenantName: n.tenant_name, off: n.usage === 'off' };
    }).sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
    stuck: [...spots.values()].map((s) => ({ ...s, people: s.people.size })).sort((a, b) => b.people - a.people || b.times - a.times).slice(0, 50),
  };
}

/** One person in one company: their visits step by step, what they can open, and where they got stuck. */
export async function usagePerson(c, tenantId, userId, days) {
  const who = (await c.query(
    `SELECT u.display_name, u.last_login_at, u.prefs->>'usage' AS usage, m.role, m.status, t.name AS tenant_name
       FROM memberships m JOIN users u ON u.id = m.user_id JOIN tenants t ON t.id = m.tenant_id WHERE m.tenant_id = $1 AND m.user_id = $2`, [tenantId, userId])).rows[0];
  if (!who) return null;
  const visits = (await c.query('SELECT * FROM usage_visits WHERE tenant_id = $1 AND user_id = $2 AND last_at > now() - make_interval(days => $3) ORDER BY started_at DESC LIMIT 200', [tenantId, userId, days])).rows.map(visitRow);
  const events = visits.length ? (await c.query('SELECT visit_id, at, kind, screen, detail FROM usage_events WHERE visit_id = ANY($1) ORDER BY visit_id, n', [visits.map((v) => v.id)])).rows.map(eventRow) : [];
  const audit = (await c.query(
    `SELECT at, action, collection, summary FROM audit_events
      WHERE tenant_id = $1 AND actor_type = 'user' AND actor_id = $2 AND at > now() - make_interval(days => $3) ORDER BY seq DESC LIMIT 2000`, [tenantId, userId, days])).rows.map(auditRow);
  const refused = (await c.query(
    `SELECT at, collection, code, message FROM sync_rejections WHERE tenant_id = $1 AND actor = $2 AND at > now() - make_interval(days => $3) ORDER BY at DESC LIMIT 50`, [tenantId, `user:${userId}`, days])).rows;
  const reports = visitsOf(visits, events, audit);
  const screens = new Map();
  for (const s of reports.flatMap((r) => r.screens)) { const x = screens.get(s.screen) || { ...s, times: 0, ms: 0 }; x.times += s.times; x.ms += s.ms; screens.set(s.screen, x); }
  return {
    tenantId, userId, name: who.display_name, role: who.role, status: who.status, tenantName: who.tenant_name, lastLoginAt: iso(who.last_login_at), off: who.usage === 'off',
    activeMs: reports.reduce((n, r) => n + r.activeMs, 0), visits: reports, screens: [...screens.values()].sort((a, b) => b.ms - a.ms), reach: reach(visits, reports),
    refused: refused.map((r) => ({ at: iso(r.at), collection: r.collection, code: r.code, message: r.message })),
  };
}
