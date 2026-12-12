import { getPool, withTenant } from '@rima/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { askAgent, checkGrounding } from '../src/agent/harness.js';
import { app } from '../src/app.js';
import { memberWithCoverage } from './helpers.js';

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
    expect(r.trace.map((t) => t.step)).toEqual(['tool:get_member_plan', 'tool:find_providers', 'grounding_check']);
  });

  it('gives a different copay for a different plan (grounding, not memorized)', async () => {
    const r = await askAgent({ tenantId: 'acme-health', memberId: hdhpMember }, 'How much is a video visit?', { forceRules: true });
    expect(r.answer).toContain('copay $45');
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
