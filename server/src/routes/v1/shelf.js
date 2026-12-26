// /api/v1/shelf: shelf stock (docs/modules/shelf.md; services/shelf.js). Quantities only, never a price.
//   POST /api/v1/shelf/take            { items: [{ itemId, qty }], jobId | shop | toLocationId, fromLocationId?, date?, note?, force? }
//   POST /api/v1/shelf/back/:moveId    { qty?, locationId? }            bring back what was taken
//   POST /api/v1/shelf/count           { items: [{ itemId, qty, spot? }], locationId? }
//   POST /api/v1/shelf/bills/:billId   { all?, locationId?, lines?: [{ index, on?, qty?, locationId?, pack? }] }
// A signed-in session only. Taking and bringing back need `jobs` or `inventory`, counting `inventory`, bills `invoices`.
import { forbidden } from '../../errors.js';
import { assertModuleOn } from '../../services/modules.js';
import { count, giveBack, shelveBill, take } from '../../services/shelf.js';
import { errorResponses, tenantCtx, who } from '../util.js';

const tags = ['shelf'];
const ID = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };
const QTY = { type: 'number', exclusiveMinimum: 0, maximum: 1000000 };
const DAY = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const SPOT = { type: ['object', 'null'], additionalProperties: false, properties: { aisle: { type: 'string', maxLength: 20 }, row: { type: 'string', maxLength: 20 }, bin: { type: 'string', maxLength: 20 } } };
const body = (required, properties) => ({ type: 'object', additionalProperties: false, required, properties });
const rows = (required, properties) => ({ type: 'array', minItems: 1, maxItems: 200, items: body(required, properties) });

const need = (req, perms, message) => { if (!perms.some((x) => req.principal.perms?.has(x))) throw forbidden(message); };

/** @param {import('fastify').FastifyInstance} app */
export default async function shelfRoutes(app, { db, records }) {
  const config = { auth: 'tenant', apiKey: false };
  const run = (req, fn) => db.withTenant(tenantCtx(req.principal), async (tx) => { await assertModuleOn(tx, 'shelf'); return fn(tx, { request: who(req).request }); }, { write: true });

  app.post('/api/v1/shelf/take', { config, schema: {
    tags, summary: 'Take items off the shelf', description: 'For a job (its cost goes on the job), for the shop\'s own use, or to another place. 409 not_enough lists what is short; send force to take it anyway.',
    body: body(['items'], { items: rows(['itemId', 'qty'], { itemId: ID, qty: QTY }), jobId: ID, shop: { type: 'boolean' }, toLocationId: ID, fromLocationId: ID, date: DAY, note: { type: 'string', maxLength: 300 }, force: { type: 'boolean' } }), response: errorResponses,
  } }, async (req, reply) => {
    need(req, ['inventory', 'jobs'], 'Taking stock needs the inventory or jobs permission.');
    const out = await run(req, (tx, o) => take(tx, records, req.principal, req.body, o));
    reply.code(201);
    return out;
  });

  app.post('/api/v1/shelf/back/:moveId', { config, schema: {
    tags, summary: 'Bring back what was taken', description: 'Puts some or all of one take back on the shelf, at what it cost then, and off the job.',
    params: body(['moveId'], { moveId: ID }), body: body([], { qty: QTY, locationId: ID }), response: errorResponses,
  } }, async (req, reply) => {
    need(req, ['inventory', 'jobs'], 'Bringing stock back needs the inventory or jobs permission.');
    const out = await run(req, (tx, o) => giveBack(tx, records, req.principal, req.params.moveId, req.body || {}, o));
    reply.code(201);
    return out;
  });

  app.post('/api/v1/shelf/count', { config, schema: {
    tags, summary: 'Count what is on the shelf', description: 'Sets how many are really there. Each difference is an adjustment with the person\'s name on it.',
    body: body(['items'], { items: rows(['itemId', 'qty'], { itemId: ID, qty: { type: 'number', minimum: 0, maximum: 1000000 }, spot: SPOT }), locationId: ID }), response: errorResponses,
  } }, async (req) => {
    need(req, ['inventory'], 'Counting stock needs the inventory permission.');
    return run(req, (tx, o) => count(tx, records, req.principal, req.body, o));
  });

  app.post('/api/v1/shelf/bills/:billId', { config, schema: {
    tags, summary: 'Put an invoice\'s items on the shelf', description: 'Puts lines without a job on the shelf (all of them with `all`), changes how many, says how many are in a box, or takes them off (on: false). Items the price book lacks are added.',
    params: body(['billId'], { billId: ID }),
    body: body([], { all: { type: 'boolean' }, locationId: ID, lines: rows(['index'], { index: { type: 'integer', minimum: 0, maximum: 199 }, on: { type: 'boolean' }, qty: QTY, locationId: ID, pack: body(['qty'], { qty: QTY, unit: { type: 'string', maxLength: 20 } }) }) }), response: errorResponses,
  } }, async (req) => {
    need(req, ['invoices'], 'Changing an invoice needs the invoices permission.');
    return run(req, (tx, o) => shelveBill(tx, records, req.principal, req.params.billId, req.body || {}, o));
  });
}
