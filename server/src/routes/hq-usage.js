// HQ customer activity (docs/modules/activity.md):
//   GET /api/hq/usage                     everybody seen lately, and where people get stuck, over all companies
//   GET /api/hq/usage/:tenantId/:userId   one person's visits, step by step (written to the company's audit log)
import { notFound } from '../errors.js';
import { hqAudit, uuidParams } from '../services/hq-common.js';
import { usageOverview, usagePerson } from '../services/usage.js';
import { KEEP_DAYS } from '../../../electrical-app/js/lib/usage.js';

const querystring = { type: 'object', additionalProperties: false, properties: { days: { type: 'integer', minimum: 1, maximum: KEEP_DAYS, default: 30 } } };

/** @param {import('fastify').FastifyInstance} app */
export default async function hqUsageRoutes(app, { db }) {
  const hq = { auth: 'hq' }, tags = ['hq'];

  app.get('/api/hq/usage', { config: hq, schema: { tags, summary: 'People seen lately and where they get stuck (screen names and cleaned messages)', querystring } }, async (req) => db.withHq(async (c) => {
    const out = await usageOverview(c, req.query.days);
    await hqAudit(c, req, null, { action: 'hq.usage_view', collection: 'usage_visits', summary: `Viewed customer activity, ${req.query.days} days` });
    return { days: req.query.days, ...out };
  }));

  app.get('/api/hq/usage/:tenantId/:userId', { config: hq, schema: { tags, summary: 'One person: visits step by step, screens, and where they got stuck (audited in the company\'s log)', params: uuidParams('tenantId', 'userId'), querystring } }, async (req) => db.withHq(async (c) => {
    const { tenantId, userId } = req.params;
    const out = await usagePerson(c, tenantId, userId, req.query.days);
    if (!out) throw notFound('No such person in this company.');
    await hqAudit(c, req, tenantId, { action: 'hq.usage_view', collection: 'usage_visits', recordId: userId, summary: `Fishtape support looked at how ${out.name} uses the app` });
    return { days: req.query.days, ...out };
  }));
}
