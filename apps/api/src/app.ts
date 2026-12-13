// Hono API. Hono is a tiny, fast web framework (like Express) that runs on Node, Bun,
// Cloudflare Workers and AWS Lambda with the same code.
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { audit, EnrollmentRequest, getPool, TASK_QUEUE, withTenant } from '@rima/shared';
import { getTemporal } from './temporal.js';
import { askAgent } from './agent/harness.js';
import { estimateCosts, getAccumulators, getFamily, getMemberPlan } from './agent/tools.js';
import { sms } from './channels/sms.js';

type Env = { Variables: { tenantId: string } };
export const app = new Hono<Env>();

app.use('*', logger());
app.use('*', cors());

app.get('/health', (c) => c.json({ ok: true }));

// Channel adapters live outside /t/*: the tenant comes from the channel itself (the number texted), not a header.
app.route('/channels/sms', sms);

// ---------- Tenant middleware ----------
// Every /t/* route needs X-Tenant-Id. In production this comes from the logged-in user's
// SSO token (SAML/OIDC), never from a header the client can set freely.
app.use('/t/*', async (c, next) => {
  const tenantId = c.req.header('x-tenant-id');
  if (!tenantId) return c.json({ error: 'X-Tenant-Id header is required' }, 400);
  const t = await getPool().query('select id from tenants where id = $1', [tenantId]);
  if (t.rowCount === 0) return c.json({ error: 'Unknown tenant' }, 404);
  c.set('tenantId', tenantId);
  await next();
});

app.get('/tenants', async (c) => {
  const r = await getPool().query('select id, name, brand_color, sms_number from tenants order by id');
  return c.json(r.rows);
});

app.get('/t/plans', async (c) => {
  const rows = await withTenant(c.get('tenantId'), async (db) => (await db.query('select id, name, benefits from plans order by id')).rows);
  return c.json(rows);
});

// ---------- Enrollment (starts a Temporal workflow) ----------
app.post('/t/enrollments', zValidator('json', EnrollmentRequest), async (c) => {
  const tenantId = c.get('tenantId');
  const body = c.req.valid('json');

  const { memberId, enrollmentId } = await withTenant(tenantId, async (db) => {
    const m = await db.query(
      'insert into members (tenant_id, first_name, last_name, dob, phone) values ($1,$2,$3,$4,$5) returning id',
      [tenantId, body.firstName, body.lastName, body.dob, body.phone || null],
    );
    const e = await db.query(
      'insert into enrollments (tenant_id, member_id, plan_id) values ($1,$2,$3) returning id',
      [tenantId, m.rows[0].id, body.planId],
    );
    await audit(db, { tenantId, actor: 'api', memberId: m.rows[0].id, purpose: 'enrollment', action: 'start_enrollment' });
    return { memberId: m.rows[0].id as string, enrollmentId: e.rows[0].id as string };
  });

  // workflowId = business key. Starting the same id twice is rejected, so a double-click
  // or a retried HTTP request cannot start two enrollments.
  try {
    const temporal = await getTemporal();
    await temporal.workflow.start('enrollmentWorkflow', {
      taskQueue: TASK_QUEUE,
      workflowId: `enrollment-${enrollmentId}`,
      args: [{ tenantId, enrollmentId, memberId, planId: body.planId, dob: body.dob, documentsTimeout: process.env.DOCS_TIMEOUT ?? '5 minutes' }],
    });
  } catch (err) {
    // The DB rows are saved but the workflow never started. Mark it so nothing is silently stuck.
    // Production fix: the "transactional outbox" pattern (save an outbox row in the same
    // transaction, and a relay starts the workflow and retries until it succeeds).
    await withTenant(tenantId, (db) =>
      db.query(`update enrollments set status = 'rejected', detail = $1 where id = $2`, [`Workflow failed to start: ${(err as Error).message}`, enrollmentId]));
    return c.json({ error: 'Enrollment service is unavailable, please retry', enrollmentId }, 503);
  }

  return c.json({ enrollmentId, memberId, workflowId: `enrollment-${enrollmentId}` }, 202);
});

app.get('/t/enrollments', async (c) => {
  const rows = await withTenant(c.get('tenantId'), async (db) =>
    (await db.query(`select e.id, e.status, e.plan_id, e.updated_at, m.id as member_id, m.first_name, m.last_name
       from enrollments e join members m on m.id = e.member_id
       order by e.updated_at desc limit 50`)).rows);
  return c.json(rows);
});

app.get('/t/enrollments/:id', async (c) => {
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const row = await withTenant(tenantId, async (db) =>
    (await db.query('select id, member_id, plan_id, status, detail, updated_at from enrollments where id = $1', [id])).rows[0]);
  if (!row) return c.json({ error: 'Not found' }, 404); // other tenants' enrollments are invisible (RLS)

  let liveStatus: string | null = null;
  try {
    liveStatus = await (await getTemporal()).workflow.getHandle(`enrollment-${id}`).query<string>('status');
  } catch { /* workflow finished or Temporal down: fall back to DB */ }
  return c.json({ ...row, liveStatus });
});

app.post('/t/enrollments/:id/verify-documents', zValidator('json', z.object({ verifiedBy: z.string().min(1) })), async (c) => {
  const id = c.req.param('id');
  const exists = await withTenant(c.get('tenantId'), async (db) => (await db.query('select 1 from enrollments where id = $1', [id])).rowCount);
  if (!exists) return c.json({ error: 'Not found' }, 404);
  await (await getTemporal()).workflow.getHandle(`enrollment-${id}`).signal('documentsVerified', c.req.valid('json'));
  return c.json({ ok: true });
});

// ---------- Agent ----------
app.post(
  '/t/agent/ask',
  zValidator('json', z.object({ memberId: z.string().uuid(), question: z.string().min(2).max(500), localHour: z.number().int().min(0).max(23).optional() })),
  async (c) => {
    const { memberId, question, localHour } = c.req.valid('json');
    const result = await askAgent({ tenantId: c.get('tenantId'), memberId }, question, { localHour });
    return c.json(result);
  },
);

// ---------- Member app: family, deductible progress, cost estimates ----------
// These call the SAME tool functions the agent uses (actor 'app'), so the app and the agent
// always show the same numbers.
const CARE_KINDS = ['nurse_line', 'telehealth', 'urgent_care', 'er', 'primary_care'];

app.get('/t/members/:id/summary', async (c) => {
  const ctx = { tenantId: c.get('tenantId'), memberId: c.req.param('id'), actor: 'app' as const };
  const [plan, family] = await Promise.all([getMemberPlan(ctx), getFamily(ctx)]);
  if (!plan || !family) return c.json({ error: 'No active coverage for this member' }, 404);
  const people = [family.subscriber, ...family.dependents];
  const rows = await Promise.all(people.map(async (p) => ({
    person: p,
    accumulators: p.covered ? await getAccumulators(ctx, { patientId: p.id }) : null,
    estimates: p.covered ? await estimateCosts(ctx, { patientId: p.id, kinds: CARE_KINDS }) : [],
  })));
  return c.json({ plan, family, people: rows });
});

const DependentInput = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  relationship: z.enum(['spouse', 'child']),
});

app.post('/t/members/:id/dependents', zValidator('json', DependentInput), async (c) => {
  const tenantId = c.get('tenantId');
  const subscriberId = c.req.param('id');
  const d = c.req.valid('json');
  const created = await withTenant(tenantId, async (db) => {
    const sub = await db.query('select id from members where id = $1 and subscriber_id is null', [subscriberId]);
    if (sub.rowCount === 0) return null;
    const r = await db.query(
      `insert into members (tenant_id, first_name, last_name, dob, relationship, subscriber_id)
       values ($1,$2,$3,$4,$5,$6) returning id`,
      [tenantId, d.firstName, d.lastName, d.dob, d.relationship, subscriberId],
    );
    await audit(db, { tenantId, actor: 'app', memberId: r.rows[0].id, purpose: 'enrollment', action: 'add_dependent', detail: { relationship: d.relationship } });
    return r.rows[0].id as string;
  });
  return created ? c.json({ id: created }, 201) : c.json({ error: 'Subscriber not found' }, 404);
});

const ClaimInput = z.object({
  patientId: z.string().uuid(),
  service: z.enum(['nurse_line', 'telehealth', 'urgent_care', 'er', 'primary_care']),
  deductibleApplied: z.number().int().min(0).max(100000),
});

// In real life claims arrive from the payer (EDI 837/835 files). Here you add them by hand to move the deductible.
app.post('/t/members/:id/claims', zValidator('json', ClaimInput), async (c) => {
  const tenantId = c.get('tenantId');
  const subscriberId = c.req.param('id');
  const claim = c.req.valid('json');
  const ok = await withTenant(tenantId, async (db) => {
    const fam = await db.query('select 1 from members where id = $1 and (id = $2 or subscriber_id = $2)', [claim.patientId, subscriberId]);
    if (fam.rowCount === 0) return false; // only this member's own family
    await db.query(
      'insert into claims (tenant_id, member_id, service, deductible_applied) values ($1,$2,$3,$4)',
      [tenantId, claim.patientId, claim.service, claim.deductibleApplied],
    );
    await audit(db, { tenantId, actor: 'app', memberId: claim.patientId, purpose: 'claims', action: 'add_claim', detail: claim });
    return true;
  });
  return ok ? c.json({ ok: true }, 201) : c.json({ error: 'Person is not in this family' }, 404);
});

// ---------- Admin: audit log + break-glass ----------
app.get('/t/admin/audit', async (c) => {
  const rows = await withTenant(c.get('tenantId'), async (db) =>
    (await db.query('select actor, member_id, purpose, action, detail, at from audit_log order by id desc limit 50')).rows);
  return c.json(rows);
});

// Break-glass: emergency access to a member record. Allowed, but a reason is REQUIRED
// and it is loudly audited so it can be reviewed later.
app.get('/t/admin/members/:id', async (c) => {
  const reason = c.req.header('x-break-glass-reason');
  const admin = c.req.header('x-admin') ?? 'unknown';
  if (!reason || reason.length < 10) return c.json({ error: 'X-Break-Glass-Reason (10+ chars) is required' }, 403);
  const tenantId = c.get('tenantId');
  const member = await withTenant(tenantId, async (db) => {
    const r = await db.query('select id, first_name, last_name, dob from members where id = $1', [c.req.param('id')]);
    await audit(db, { tenantId, actor: `admin:${admin}`, memberId: c.req.param('id'), purpose: 'break_glass', action: 'read_member', detail: { reason } });
    return r.rows[0];
  });
  return member ? c.json(member) : c.json({ error: 'Not found' }, 404);
});

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err.message }, 500);
});
