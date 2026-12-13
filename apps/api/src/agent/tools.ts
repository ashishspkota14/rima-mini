// AGENT TOOLS = small, typed functions the agent is allowed to call.
// The agent never touches the database directly. Each tool:
//   1. is scoped to ONE tenant (RLS) and ONE member's family
//   2. writes a purpose-of-use audit row
//   3. returns plain JSON that the answer must be grounded on
// The member app calls these SAME functions (actor 'app'), so app and agent cannot disagree.
import { audit, withTenant, type Benefits } from '@rima/shared';
import type pg from 'pg';
import { ageOn, computeAccumulators, estimateCost, isCoveredDependent, type Accumulators, type Estimate } from '../benefits.js';

export interface ToolContext {
  tenantId: string;
  memberId: string;            // the subscriber who is asking
  actor?: 'agent' | 'app';
}

export interface MemberPlan {
  planId: string;
  planName: string;
  benefits: Benefits;
}

export interface Provider {
  name: string;
  kind: string;
  phone: string;
  open24h: boolean;
}

export interface Person {
  id: string;
  firstName: string;
  relationship: 'subscriber' | 'spouse' | 'child';
  age: number;
  covered: boolean;
}

export interface Family {
  subscriber: Person;
  dependents: Person[];
}

const actorOf = (ctx: ToolContext) => ctx.actor ?? 'agent';

async function loadPlan(c: pg.PoolClient, subscriberId: string): Promise<MemberPlan | null> {
  const r = await c.query(
    `select p.id, p.name, p.benefits
       from coverages cv join plans p on p.id = cv.plan_id
      where cv.member_id = $1
      order by cv.created_at desc limit 1`,
    [subscriberId],
  );
  return r.rowCount === 0 ? null : { planId: r.rows[0].id, planName: r.rows[0].name, benefits: r.rows[0].benefits };
}

async function loadFamily(c: pg.PoolClient, subscriberId: string): Promise<Family | null> {
  const r = await c.query(
    `select id, first_name, relationship, dob, subscriber_id
       from members where id = $1 or subscriber_id = $1
      order by (subscriber_id is null) desc, dob`,
    [subscriberId],
  );
  const people: Person[] = r.rows.map((x) => {
    const age = ageOn(x.dob);
    return { id: x.id, firstName: x.first_name, relationship: x.relationship, age, covered: isCoveredDependent(x.relationship, age) };
  });
  const subscriber = people.find((p) => p.id === subscriberId);
  return subscriber ? { subscriber, dependents: people.filter((p) => p.id !== subscriberId) } : null;
}

export async function getMemberPlan(ctx: ToolContext): Promise<MemberPlan | null> {
  return withTenant(ctx.tenantId, async (c) => {
    const plan = await loadPlan(c, ctx.memberId);
    await audit(c, { tenantId: ctx.tenantId, actor: actorOf(ctx), memberId: ctx.memberId, purpose: 'member_support', action: 'read_plan' });
    return plan;
  });
}

export async function getFamily(ctx: ToolContext): Promise<Family | null> {
  return withTenant(ctx.tenantId, async (c) => {
    const family = await loadFamily(c, ctx.memberId);
    await audit(c, { tenantId: ctx.tenantId, actor: actorOf(ctx), memberId: ctx.memberId, purpose: 'member_support', action: 'read_family' });
    return family;
  });
}

/** Deductible progress for one person in the family, derived from claims for the current year. */
export async function getAccumulators(ctx: ToolContext, args: { patientId: string }): Promise<(Accumulators & { patientId: string }) | null> {
  return withTenant(ctx.tenantId, async (c) => {
    const plan = await loadPlan(c, ctx.memberId);
    const family = await loadFamily(c, ctx.memberId);
    if (!plan || !family) return null;
    const ids = [family.subscriber.id, ...family.dependents.map((d) => d.id)];
    if (!ids.includes(args.patientId)) return null; // only this member's own family
    const r = await c.query(
      `select coalesce(sum(deductible_applied) filter (where member_id = $1), 0)::int as person_met,
              coalesce(sum(deductible_applied), 0)::int as family_met
         from claims
        where member_id = any($2) and extract(year from service_date) = extract(year from current_date)`,
      [args.patientId, ids],
    );
    await audit(c, { tenantId: ctx.tenantId, actor: actorOf(ctx), memberId: args.patientId, purpose: 'member_support', action: 'read_accumulators' });
    return { patientId: args.patientId, ...computeAccumulators(plan.benefits, r.rows[0].person_met, r.rows[0].family_met) };
  });
}

/** What this person would pay for each kind of care right now. Same function the app uses. */
export async function estimateCosts(ctx: ToolContext, args: { patientId: string; kinds: string[] }): Promise<Estimate[]> {
  const plan = await getMemberPlan({ ...ctx });
  const acc = await getAccumulators(ctx, { patientId: args.patientId });
  if (!plan || !acc) return [];
  return args.kinds.map((k) => estimateCost(plan.benefits, acc, k)).filter((e): e is Estimate => e !== null);
}

export async function findProviders(ctx: ToolContext, args: { kinds: string[]; open24hOnly?: boolean }): Promise<Provider[]> {
  return withTenant(ctx.tenantId, async (c) => {
    const r = await c.query(
      `select pr.name, pr.kind, pr.phone, pr.open_24h
         from providers pr
         join coverages cv on cv.plan_id = any(pr.in_network_plan_ids)
        where cv.member_id = $1
          and pr.kind = any($2)
          and ($3::boolean is false or pr.open_24h)
        order by pr.open_24h desc, pr.name`,
      [ctx.memberId, args.kinds, args.open24hOnly ?? false],
    );
    await audit(c, {
      tenantId: ctx.tenantId, actor: actorOf(ctx), memberId: ctx.memberId,
      purpose: 'member_support', action: 'find_providers', detail: args,
    });
    return r.rows.map((x) => ({ name: x.name, kind: x.kind, phone: x.phone, open24h: x.open_24h }));
  });
}

/** Tool definitions in the JSON Schema shape LLM APIs expect (used when ANTHROPIC_API_KEY is set). */
export const toolSchemas = [
  {
    name: 'get_member_plan',
    description: "Get the member's plan: deductibles, copays, allowed prices, and plan notes.",
    input_schema: { type: 'object' as const, properties: {} },
  },
  {
    name: 'get_family',
    description: 'Get the member and their dependents (id, first name, relationship, age, and whether they are covered).',
    input_schema: { type: 'object' as const, properties: {} },
  },
  {
    name: 'get_accumulators',
    description: 'Deductible progress this year for one person in the family (personal and family amounts met and remaining).',
    input_schema: { type: 'object' as const, properties: { patientId: { type: 'string' } }, required: ['patientId'] },
  },
  {
    name: 'estimate_costs',
    description: 'What one person would pay right now for each kind of care, using the plan and deductible progress.',
    input_schema: {
      type: 'object' as const,
      properties: { patientId: { type: 'string' }, kinds: { type: 'array', items: { type: 'string' } } },
      required: ['patientId', 'kinds'],
    },
  },
  {
    name: 'find_providers',
    description: 'Find in-network providers for the member. kinds: urgent_care, er, telehealth, nurse_line, pediatrics.',
    input_schema: {
      type: 'object' as const,
      properties: {
        kinds: { type: 'array', items: { type: 'string' } },
        open24hOnly: { type: 'boolean' },
      },
      required: ['kinds'],
    },
  },
];
