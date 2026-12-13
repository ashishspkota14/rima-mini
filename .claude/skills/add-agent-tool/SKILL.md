---
name: add-agent-tool
description: Checklist for adding a new tool the benefits agent can call. Use whenever a change adds or modifies a function in apps/api/src/agent/tools.ts.
---

# Adding an agent tool

Every tool must be tenant-scoped, audited, grounded, traced, and covered by tests and evals.

1. **Implement** the function in `apps/api/src/agent/tools.ts`:
   - Signature `(ctx: ToolContext, args) => Promise<JSON-serializable>`.
   - Run all queries inside `withTenant(ctx.tenantId, ...)`.
   - Restrict results to the asking member's own family; return `null` otherwise.
   - Write an `audit()` row with `actor: ctx.actor ?? 'agent'` and a specific `action`.
   - Return numbers as numbers, not formatted strings, so grounding can verify them.
   - Business rules (coverage, cost) go in `benefits.ts`, not in the tool.
2. **Describe** it in `toolSchemas` with a precise description and JSON Schema input.
3. **Wire** it into `runTool()` (model brain) and, if needed, the rules brain in `harness.ts`, using
   `traced()` so every call appears in the trace.
4. **Test** in `apps/api/test/`: correct result, other-tenant access returns nothing, audit row written.
5. **Eval**: add at least one case to `apps/api/evals/cases.json` with `mustInclude` and `mustNotInclude`.
6. **Verify**: `npm run typecheck && npm test && npm run evals` all pass.
