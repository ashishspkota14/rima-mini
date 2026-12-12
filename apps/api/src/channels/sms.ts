// SMS CHANNEL ADAPTER
// A channel adapter does three things and nothing else:
//   1. Turn the channel's message into (tenant, member, question)
//   2. Call the SAME agent every other channel uses
//   3. Turn the answer back into the channel's format (here: short text in TwiML XML)
// The agent, tools, grounding and audit log do not change at all. Adding Slack or Teams
// later means writing another small file like this one.
//
// The request shape matches Twilio's incoming-SMS webhook (form fields From, To, Body).
// Production: verify the X-Twilio-Signature header so nobody can fake a member's number.
import { Hono } from 'hono';
import { getPool, withTenant } from '@rima/shared';
import { askAgent } from '../agent/harness.js';

export const sms = new Hono();

const SMS_LIMIT = 600; // a few SMS segments; long answers get cut with a pointer to the app

/** Current hour (0-23) in the tenant's time zone, so "11pm" logic matches the member's clock. */
export function hourIn(timezone: string, now = new Date()): number {
  const h = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: timezone }).format(now);
  return Number(h);
}

function twiml(message: string): string {
  const safe = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${safe}</Message></Response>`;
}

/** Make the web answer fit a text message: plain lines, no markdown, length-capped. */
export function toSms(answer: string): string {
  const text = answer.replace(/\*\*/g, '').trim();
  return text.length <= SMS_LIMIT ? text : `${text.slice(0, SMS_LIMIT - 40).trimEnd()}... Full answer in the app.`;
}

sms.post('/', async (c) => {
  const form = await c.req.parseBody();
  const from = String(form.From ?? '').trim();
  const to = String(form.To ?? '').trim();
  const body = String(form.Body ?? '').trim();
  c.header('Content-Type', 'text/xml');

  if (!from || !to || !body) return c.body(twiml('Sorry, we could not read that message.'), 400);

  // 1a. Which tenant? The number the member texted tells us (each tenant has its own number).
  const t = await getPool().query('select id, timezone from tenants where sms_number = $1', [to]);
  if (t.rowCount === 0) return c.body(twiml('This number is not in service.'), 404);
  const { id: tenantId, timezone } = t.rows[0] as { id: string; timezone: string };

  // 1b. Which member? Looked up INSIDE the tenant (RLS), so a phone in another tenant is invisible.
  const member = await withTenant(tenantId, async (db) =>
    (await db.query('select id from members where phone = $1', [from])).rows[0] as { id: string } | undefined);
  if (!member) {
    // Do not reveal whether this phone exists anywhere else.
    return c.body(twiml('We could not find your account for this number. Please use the app or call the number on your member card.'));
  }

  // 2. Same agent as the web app.
  const result = await askAgent({ tenantId, memberId: member.id }, body, { localHour: hourIn(timezone) });

  // 3. Format for SMS.
  return c.body(twiml(toSms(result.answer)));
});
