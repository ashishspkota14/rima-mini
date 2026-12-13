# Rules for coding agents in this repository

These rules keep agent-written changes correct, safe, and consistent. Follow them for every change.

## Commands

- `npm test`: all tests (API, agent, SMS, benefits, worker)
- `npm run evals`: agent evals; must stay at 100%
- `npm run typecheck`: must be clean
- `npm run db:reset`: recreate schema and seed (wipes data)

A change is done only when typecheck, tests, and evals all pass.

## Data access and tenancy

- Read or write tenant data **only** inside `withTenant(tenantId, ...)`. Never query tenant tables on the bare pool.
- Every new tenant table needs `tenant_id`, row level security, `FORCE ROW LEVEL SECURITY`, and the
  `tenant_isolation` policy (add it to the array in `db/schema.sql`).
- The application never connects as a superuser or a role with `BYPASSRLS`. Schema changes run as the admin
  role; the app runs as `app_user`.
- Never trust a tenant id from the request body. It comes from the authenticated context (header in
  development) or from the channel (the number texted).

## Audit and privacy

- Every read or write of member data writes an `audit_log` row with actor, member, purpose, and action.
- Never log PII (names, dates of birth, phone numbers, plan details) to stdout or traces.
- Break-glass access requires a reason and must be audited with purpose `break_glass`.

## Agent

- The agent answers only from tool output. Never hard-code a copay, cost, phone number, or provider.
- New agent tools follow the `add-agent-tool` skill in `.claude/skills/`.
- Coverage and cost rules live **only** in `apps/api/src/benefits.ts` (pure functions). The app and the agent
  must both call it; do not duplicate the math.
- Guardrails run before tools and the model. Do not move emergency handling after a tool call.
- Every change to agent behavior adds or updates an eval case in `apps/api/evals/cases.json`.
- Do not weaken `checkGrounding`. If a legitimate answer fails grounding, fix the tool output, not the check.

## Temporal

- Workflow code must be deterministic: no I/O, `Date.now()`, `Math.random()`, or database calls in
  `workflows.ts`. Put side effects in activities.
- Activities must be idempotent; use natural keys and `ON CONFLICT` so retries cannot duplicate work.
- Workflow ids are business keys (`enrollment-<id>`).

## Channels

- Channel adapters only translate: message in, `askAgent()`, formatted reply out. No business logic in adapters.
- Each adapter has tests for: a known member, an unknown sender, and a sender from another tenant.

## Style

- TypeScript strict mode; validate all external input with Zod.
- Keep functions small and comments focused on why, not what.
