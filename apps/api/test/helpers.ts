import { withTenant } from '@rima/shared';

/** Create a member who already has coverage (skips the workflow, for agent tests and evals). */
export async function memberWithCoverage(tenantId: string, planId: string, phone?: string): Promise<string> {
  return withTenant(tenantId, async (c) => {
    const m = await c.query(`insert into members (tenant_id, first_name, last_name, dob, phone) values ($1,'Eval','Member','1988-05-05',$2) returning id`, [tenantId, phone ?? null]);
    const e = await c.query(`insert into enrollments (tenant_id, member_id, plan_id, status) values ($1,$2,$3,'active') returning id`, [tenantId, m.rows[0].id, planId]);
    await c.query(`insert into coverages (enrollment_id, tenant_id, member_id, plan_id, starts_on) values ($1,$2,$3,$4,current_date)`, [e.rows[0].id, tenantId, m.rows[0].id, planId]);
    return m.rows[0].id as string;
  });
}

export async function addDependent(tenantId: string, subscriberId: string, firstName: string, dob: string, relationship: 'child' | 'spouse' = 'child'): Promise<string> {
  return withTenant(tenantId, async (c) => {
    const r = await c.query(
      `insert into members (tenant_id, first_name, last_name, dob, relationship, subscriber_id) values ($1,$2,'Member',$3,$4,$5) returning id`,
      [tenantId, firstName, dob, relationship, subscriberId],
    );
    return r.rows[0].id as string;
  });
}

export async function addClaim(tenantId: string, memberId: string, deductibleApplied: number, service = 'primary_care'): Promise<void> {
  await withTenant(tenantId, (c) =>
    c.query('insert into claims (tenant_id, member_id, service, deductible_applied) values ($1,$2,$3,$4)', [tenantId, memberId, service, deductibleApplied]));
}
