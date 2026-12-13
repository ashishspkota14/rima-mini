// EVALS = tests for AI behavior. Run a fixed set of real questions, score each answer,
// and track the pass rate every time you change a prompt, a tool, or the model.
// Usage: npm run evals            (uses Claude if ANTHROPIC_API_KEY is set, else rules)
import { getPool } from '@rima/shared';
import { readFileSync } from 'node:fs';
import { askAgent } from '../src/agent/harness.js';
import { addClaim, addDependent, memberWithCoverage } from '../test/helpers.js';

interface Case {
  id: string; plan: string; question: string; localHour?: number;
  dependents?: { firstName: string; dob: string; relationship?: 'child' | 'spouse' }[];
  claims?: { who: string; amount: number }[];   // who: 'self' or a dependent's first name
  mustInclude: string[]; mustNotInclude: string[];
}
const cases: Case[] = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));

let passed = 0;
const latencies: number[] = [];
for (const k of cases) {
  const memberId = await memberWithCoverage('acme-health', k.plan);
  const ids: Record<string, string> = { self: memberId };
  for (const d of k.dependents ?? []) ids[d.firstName] = await addDependent('acme-health', memberId, d.firstName, d.dob, d.relationship ?? 'child');
  for (const cl of k.claims ?? []) await addClaim('acme-health', ids[cl.who], cl.amount);
  const t0 = performance.now();
  const r = await askAgent({ tenantId: 'acme-health', memberId }, k.question, { localHour: k.localHour });
  latencies.push(performance.now() - t0);

  const missing = k.mustInclude.filter((s) => !r.answer.includes(s));
  const forbidden = k.mustNotInclude.filter((s) => r.answer.includes(s));
  const ok = missing.length === 0 && forbidden.length === 0 && r.grounded;
  if (ok) passed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${k.id.padEnd(22)} brain=${r.brain}${missing.length ? ` missing=${JSON.stringify(missing)}` : ''}${forbidden.length ? ` forbidden=${JSON.stringify(forbidden)}` : ''}${r.grounded ? '' : ` ungrounded=${JSON.stringify(r.ungrounded)}`}`);
}
latencies.sort((a, b) => a - b);
const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))];
console.log(`\n${passed}/${cases.length} passed (${Math.round((passed / cases.length) * 100)}%), p95 latency ${Math.round(p95)} ms`);
await getPool().end();
process.exit(passed === cases.length ? 0 : 1);
