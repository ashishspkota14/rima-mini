import { getPool } from '@rima/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { hourIn, toSms } from '../src/channels/sms.js';
import { memberWithCoverage } from './helpers.js';

// A random phone per run so tests never collide with earlier data
const phone = `+1303${Math.floor(1000000 + Math.random() * 8999999)}`;
beforeAll(async () => { await memberWithCoverage('acme-health', 'acme-ppo', phone); });
afterAll(async () => { await getPool().end(); });

function text(from: string, to: string, body: string) {
  return app.request('/channels/sms', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: from, To: to, Body: body }).toString(),
  });
}

describe('SMS channel adapter', () => {
  it('answers a member who texts their company number, as TwiML', async () => {
    const res = await text(phone, '+13035550100', 'What is my deductible?');
    const xml = await res.text();
    expect(res.headers.get('content-type')).toContain('text/xml');
    expect(xml).toContain('<Response><Message>');
    expect(xml).toContain('$500');               // Acme PPO deductible, from the member's own plan
  });

  it('uses the same guardrail as the web app', async () => {
    const xml = await (await text(phone, '+13035550100', 'my son is not breathing')).text();
    expect(xml).toContain('911');
  });

  it('does not find the member when they text ANOTHER company number (tenant isolation)', async () => {
    const xml = await (await text(phone, '+13035550200', 'What is my deductible?')).text();
    expect(xml).toContain('could not find your account');
    expect(xml).not.toContain('$500');
  });

  it('rejects unknown company numbers and empty messages', async () => {
    expect((await text(phone, '+19999999999', 'hi')).status).toBe(404);
    expect((await text(phone, '+13035550100', '')).status).toBe(400);
  });

  it('formats long answers for SMS and computes the tenant local hour', () => {
    expect(toSms('x'.repeat(2000)).length).toBeLessThanOrEqual(600);
    expect(hourIn('America/Denver', new Date('2026-12-12T06:00:00Z'))).toBe(23); // 11pm in Denver
  });
});
