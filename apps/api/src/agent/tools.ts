// AGENT TOOLS = small, typed functions the agent is allowed to call.
// The agent never touches the database directly. Each tool:
//   1. is scoped to ONE tenant (RLS) and ONE member
//   2. writes a purpose-of-use audit row
//   3. returns plain JSON that the answer must be grounded on
import { audit, withTenant, type Benefits } from '@rima/shared';

export interface ToolContext {
  tenantId: string;
  memberId: string;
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

export async function getMemberPlan(ctx: ToolContext): Promise<MemberPlan | null> {
  return withTenant(ctx.tenantId, async (c) => {
    const r = await c.query(
      `select p.id, p.name, p.benefits
         from coverages cv join plans p on p.id = cv.plan_id
        where cv.member_id = $1
        order by cv.created_at desc limit 1`,
      [ctx.memberId],
    );
    await audit(c, { tenantId: ctx.tenantId, actor: 'agent', memberId: ctx.memberId, purpose: 'member_support', action: 'read_plan' });
    if (r.rowCount === 0) return null;
    return { planId: r.rows[0].id, planName: r.rows[0].name, benefits: r.rows[0].benefits };
  });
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
      tenantId: ctx.tenantId, actor: 'agent', memberId: ctx.memberId,
      purpose: 'member_support', action: 'find_providers', detail: args,
    });
    return r.rows.map((x) => ({ name: x.name, kind: x.kind, phone: x.phone, open24h: x.open_24h }));
  });
}

/** Tool definitions in the JSON Schema shape LLM APIs expect (used when ANTHROPIC_API_KEY is set). */
export const toolSchemas = [
  {
    name: 'get_member_plan',
    description: "Get the member's own plan: deductible, copays per service, and plan notes.",
    input_schema: { type: 'object' as const, properties: {} },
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
