// POST /api/v1/usage: what the app noticed about how it is being used (docs/modules/activity.md). Screen names
// and cleaned labels only. Not kept for a person who turned it off, or for crew signed in with a PIN.
import { cleanBatch, MAX_EVENTS } from '../../../electrical-app/js/lib/usage.js';

const text = (max) => ({ type: 'string', maxLength: max });
const body = {
  type: 'object', required: ['visit', 'events'], additionalProperties: false,
  properties: {
    visit: { type: 'string', format: 'uuid' }, device: text(20), native: { type: 'boolean' },
    can: { type: 'array', maxItems: 100, items: text(40) },
    events: {
      type: 'array', minItems: 1, maxItems: 100,
      items: { type: 'object', required: ['n', 'k'], additionalProperties: false, properties: { n: { type: 'integer', minimum: 0, maximum: MAX_EVENTS - 1 }, ago: { type: 'number', minimum: 0 }, k: text(20), s: text(80), d: text(1000) } },
    },
  },
};

/** @param {import('fastify').FastifyInstance} app */
export default async function usageRoutes(app, { db, config }) {
  app.post('/api/v1/usage', {
    config: { auth: 'tenant', apiKey: false, rateLimit: config.rateLimit.enabled ? { max: 120, timeWindow: '1 minute' } : false }, bodyLimit: 128 * 1024,
    schema: { tags: ['auth'], summary: 'Screens opened, buttons pressed and errors met, so Fishtape can help (never what was typed)', body },
  }, async (req, reply) => {
    const p = req.principal, batch = cleanBatch(req.body);
    reply.code(204);
    if (!batch || p.crew) return;
    if ((await db.query("SELECT prefs->>'usage' AS usage FROM users WHERE id = $1", [p.userId])).rows[0]?.usage === 'off') return;
    await db.query('SELECT usage_add($1, $2, $3::jsonb)', [p.tenantId, p.userId, JSON.stringify(batch)]);
  });
}
