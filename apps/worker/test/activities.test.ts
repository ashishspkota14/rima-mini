// Activity tests run against the real Postgres database (run `npm run db:reset` first).
import { MockActivityEnvironment } from '@temporalio/testing';
import { getPool, withTenant, type EnrollmentInput } from '@rima/shared';
import { afterAll, describe, expect, it } from 'vitest';
import * as activities from '../src/activities.js';

afterAll(async () => { await getPool().end(); });

async function newEnrollment(tenantId = 'acme-health', planId = 'acme-ppo'): Promise<EnrollmentInput> {
  return withTenant(tenantId, async (c) => {
    const m = await c.query(`insert into members (tenant_id, first_name, last_name, dob) values ($1,'Test','User','1990-01-01') returning id`, [tenantId]);
    const e = await c.query(`insert into enrollments (tenant_id, member_id, plan_id) values ($1,$2,$3) returning id`, [tenantId, m.rows[0].id, planId]);
    return { tenantId, enrollmentId: e.rows[0].id, memberId: m.rows[0].id, planId, dob: '1990-01-01', documentsTimeout: '1 minute' };
  });
}

describe('activities', () => {
  const env = new MockActivityEnvironment();

  it('createCoverage is idempotent: running it 3 times creates 1 row', async () => {
    const input = await newEnrollment();
    for (let i = 0; i < 3; i++) await env.run(activities.createCoverage, input);
    const count = await withTenant(input.tenantId, (c) =>
      c.query('select count(*)::int as n from coverages where enrollment_id = $1', [input.enrollmentId]));
    expect(count.rows[0].n).toBe(1);
  });

  it('checkEligibility rejects a plan from another tenant (RLS hides it)', async () => {
    const input = await newEnrollment();
    const res = await env.run(activities.checkEligibility, { ...input, planId: 'blue-basic' });
    expect(res.eligible).toBe(false);
  });

  it('checkEligibility rejects a future date of birth', async () => {
    const input = await newEnrollment();
    const res = await env.run(activities.checkEligibility, { ...input, dob: '2999-01-01' });
    expect(res).toEqual({ eligible: false, reason: 'Date of birth is invalid or in the future' });
  });
});
