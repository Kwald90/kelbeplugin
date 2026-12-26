// How many emails to customers the office can send by hand in a day: ticket copies, written notices and
// statements (routes/v1/tickets.js, receivables.js). They go through the company's own email account, and
// this stops a stolen sign-in or a stuck button from emptying it (CLAUDE.md C.3).
import { ApiError } from '../errors.js';

export const CUSTOMER_SENDS_PER_DAY = 200;
/** On top of the general limit: presses a minute for one person. */
export const SEND_RATE = { max: 10, timeWindow: '1 minute' };
const KINDS = ['ticket_copy', 'ticket_notice', 'statement'];

/** Throws 429 daily_limit once the company has sent this many in 24 hours. Deleted ones count. */
export async function assertSendRoom(tx, max = CUSTOMER_SENDS_PER_DAY) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`customer_sends:${tx.tenantId}`]); // two at once can't both take the last one
  const { rows } = await tx.query("SELECT count(*)::int AS n FROM outbox WHERE tenant_id = $1 AND created_at > now() - interval '24 hours' AND data->>'kind' = ANY($2)", [tx.tenantId, KINDS]);
  if (rows[0].n >= max) throw new ApiError(429, 'daily_limit', `${max} emails to customers went out in the last 24 hours, which is the most for a day. Print this one, or send it tomorrow.`);
}
