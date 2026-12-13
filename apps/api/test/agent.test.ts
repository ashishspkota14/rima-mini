import { getPool, withTenant } from '@rima/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { askAgent, checkGrounding } from '../src/agent/harness.js';
import { app } from '../src/app.js';
import { addClaim, addDependent, memberWithCoverage } from './helpers.js';

let ppoMember: string;
let hdhpMember: string;
beforeAll(async () => {
  ppoMember = await memberWithCoverage('acme-health', 'acme-ppo');
  hdhpMember = await memberWithCoverage('acme-health', 'acme-hdhp');
});
afterAll(async () => { await getPool().end(); });

describe('agent harness (rules brain)', () => {
  it('answers the late-night fever question from the member\'s OWN plan', async () => {
    const r = await askAgent({ tenantId: 'acme-health', memberId: ppoMember }, 'My kid has a fever, what should I do?', { localHour: 23, forceRules: true });
    expect(r.grounded).toBe(true);
    expect(r.answer).toContain('Acme 24/7 Nurse Line');
    expect(r.answer).toContain('copay $0');               // PPO telehealth is free
    expect(r.answer).not.toContain('Boulder Kids Urgent Care'); // closed at 11pm
    expect(r.trace.map((t) => t.step)).toEqual(['tool:get_member_plan', 'tool:get_family', 'tool:get_accumulators', 'tool:find_providers', 'tool:estimate_costs', 'grounding_check']);
  });

  it('gives a different cost for a different plan (grounding, not memorized)', async () => {
    const r = await askAgent({ tenantId: 'acme-health', memberId: hdhpMember }, 'How much is a video visit?', { forceRules: true });
    expect(r.answer).toContain('you pay about $79');   // HDHP, deductible not met: full allowed price
    expect(r.answer).toContain('copay $45 after deductible');
  });

  it('emergency guardrail short-circuits before any tool call', async () => {
    const r = await askAgent({ tenantId: 'acme-health', memberId: ppoMember }, 'my son is not breathing', { forceRules: true });
    expect(r.answer).toMatch(/911/);
    expect(r.trace.some((t) => t.step.startsWith('tool:'))).toBe(false);
  });

  it('cannot read a member from another tenant (RLS)', async () => {
    const r = await askAgent({ tenantId: 'blue-river', memberId: ppoMember }, 'What is my deductible?', { forceRules: true });
    expect(r.answer).toMatch(/could not find active coverage/);
  });

  it('writes a purpose-of-use audit row for every tool call', async () => {
    await askAgent({ tenantId: 'acme-health', memberId: ppoMember }, 'What is my deductible?', { forceRules: true });
    const rows = await withTenant('acme-health', (c) =>
      c.query(`select purpose, action from audit_log where member_id = $1 and actor = 'agent'`, [ppoMember]));
    expect(rows.rows.length).toBeGreaterThan(0);
    expect(rows.rows.every((r) => r.purpose === 'member_support')).toBe(true);
  });
});

describe('dependents and accumulators', () => {
  it('answers the fever question for the right child with the family deductible', async () => {
    const parent = await memberWithCoverage('acme-health', 'acme-hdhp');
    const leo = await addDependent('acme-health', parent, 'Leo', '2020-03-01');
    await addClaim('acme-health', parent, 1500);
    await addClaim('acme-health', leo, 400);
    const r = await askAgent({ tenantId: 'acme-health', memberId: parent }, 'My son has a fever', { localHour: 14, forceRules: true });
    expect(r.grounded).toBe(true);
    expect(r.answer).toContain('Leo is covered as a dependent on Acme HDHP Saver');
    expect(r.answer).toContain('Your family has met $1900 of the $6000 family deductible, and Leo has met $400 of $3000');
    expect(r.answer).toContain('you pay about $180');
  });

  it('asks which child when there are two and no name', async () => {
    const parent = await memberWithCoverage('acme-health', 'acme-ppo');
    await addDependent('acme-health', parent, 'Maya', '2016-06-01');
    await addDependent('acme-health', parent, 'Leo', '2020-03-01');
    const r = await askAgent({ tenantId: 'acme-health', memberId: parent }, 'my kid has a fever', { forceRules: true });
    expect(r.answer).toMatch(/Maya and Leo\. Who is sick\?/);
    expect(r.trace.some((t) => t.step === 'tool:find_providers')).toBe(false); // no guessing
  });

  it('uses the name when given', async () => {
    const parent = await memberWithCoverage('acme-health', 'acme-ppo');
    await addDependent('acme-health', parent, 'Maya', '2016-06-01');
    await addDependent('acme-health', parent, 'Leo', '2020-03-01');
    const r = await askAgent({ tenantId: 'acme-health', memberId: parent }, 'Maya has a fever', { forceRules: true });
    expect(r.answer).toContain('Maya is covered as a dependent');
  });

  it('says a 26+ child is no longer covered', async () => {
    const parent = await memberWithCoverage('acme-health', 'acme-ppo');
    await addDependent('acme-health', parent, 'Sam', '1998-01-01');
    const r = await askAgent({ tenantId: 'acme-health', memberId: parent }, 'my daughter has a fever', { forceRules: true });
    expect(r.answer).toMatch(/Sam is \d+, so Sam is no longer covered/);
  });

  it('flags a fake $5 copay even though 5 appears in phone numbers (grounding fix)', async () => {
    const r = await askAgent({ tenantId: 'acme-health', memberId: ppoMember }, 'fever', { forceRules: true });
    const toolLike = [{ phone: '1-800-555-0100', copays: { nurse_line: 0 } }];
    expect(r.grounded).toBe(true);
    expect(checkGrounding('Nurse line copay $5', toolLike)).toEqual(['$5']);
  });
});

describe('database role safety', () => {
  // Regression test: on Docker the default user is a superuser, and superusers SKIP RLS.
  it('the app connects as a role that cannot bypass row level security', async () => {
    const r = await getPool().query('select rolsuper, rolbypassrls from pg_roles where rolname = current_user');
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });
  it('with no tenant set, the app sees zero rows', async () => {
    const r = await getPool().query('select count(*)::int as n from plans');
    expect(r.rows[0].n).toBe(0);
  });
});

describe('grounding check', () => {
  it('flags a copay that is not in tool output', () => {
    expect(checkGrounding('Your copay is $99', [{ copays: { er: 250 } }])).toEqual(['$99']);
    expect(checkGrounding('Your copay is $250', [{ copays: { er: 250 } }])).toEqual([]);
  });
});

describe('HTTP API', () => {
  it('rejects requests without a tenant', async () => {
    const res = await app.request('/t/plans');
    expect(res.status).toBe(400);
  });
  it('lists only the tenant\'s plans', async () => {
    const res = await app.request('/t/plans', { headers: { 'x-tenant-id': 'blue-river' } });
    const plans = (await res.json()) as { id: string }[];
    expect(plans.map((p) => p.id)).toEqual(['blue-basic']);
  });
  it('break-glass requires a reason', async () => {
    const res = await app.request(`/t/admin/members/${ppoMember}`, { headers: { 'x-tenant-id': 'acme-health' } });
    expect(res.status).toBe(403);
    const ok = await app.request(`/t/admin/members/${ppoMember}`, {
      headers: { 'x-tenant-id': 'acme-health', 'x-admin': 'aashish', 'x-break-glass-reason': 'Member called support, identity verified' },
    });
    expect(ok.status).toBe(200);
  });
});
