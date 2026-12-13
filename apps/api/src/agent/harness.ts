// AGENT HARNESS = the loop around the model: decide which tools to call, call them,
// trace every step, build the answer ONLY from tool results, then check grounding.
//
// Two "brains":
//   - Claude (if ANTHROPIC_API_KEY is set): the model picks tools with tool use.
//   - Rule-based planner (default): keyword routing. Same tools, same tracing, same grounding check.
// The harness, tools, guardrails and evals do not change when you swap the brain. That is the point.
import Anthropic from '@anthropic-ai/sdk';
import type { Estimate } from '../benefits.js';
import {
  estimateCosts, findProviders, getAccumulators, getFamily, getMemberPlan, toolSchemas,
  type Family, type MemberPlan, type Person, type Provider, type ToolContext,
} from './tools.js';

export interface TraceStep {
  step: string;
  input?: unknown;
  ms: number;
  ok: boolean;
}

export interface AgentAnswer {
  answer: string;
  brain: 'claude' | 'rules';
  sources: string[];          // which tool results the answer used
  grounded: boolean;          // every $ amount and phone number appears in tool output
  ungrounded: string[];       // facts in the answer we could NOT find in tool output
  trace: TraceStep[];
}

const EMERGENCY = /(not breathing|can'?t breathe|trouble breathing|unresponsive|seizure|chest pain|blue lips|stroke)/i;
const CHILD_WORDS = /\b(son|daughter|kid|kids|child|baby|boy|girl|toddler|teen|teenager)\b/i;
const SPOUSE_WORDS = /\b(wife|husband|spouse|partner)\b/i;

const KIND_TO_COPAY: Record<string, string> = {
  nurse_line: 'nurse_line', telehealth: 'telehealth', urgent_care: 'urgent_care', er: 'er', pediatrics: 'primary_care',
};
const KIND_LABEL: Record<string, string> = {
  nurse_line: 'Nurse line', telehealth: 'Video visit', urgent_care: 'Urgent care', er: 'Emergency room', pediatrics: 'Pediatrician',
};

/** Wrap a tool call so every call is timed and recorded in the trace. */
async function traced<T>(trace: TraceStep[], step: string, input: unknown, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    const out = await fn();
    trace.push({ step, input, ms: Math.round(performance.now() - t0), ok: true });
    return out;
  } catch (e) {
    trace.push({ step, input, ms: Math.round(performance.now() - t0), ok: false });
    throw e;
  }
}

/** Every number that appears as a VALUE in the tool output (not digits buried inside phone numbers). */
function numericValues(x: unknown, out = new Set<number>()): Set<number> {
  if (typeof x === 'number') out.add(x);
  else if (typeof x === 'string' && /^\d+(\.\d+)?$/.test(x)) out.add(Number(x));
  else if (Array.isArray(x)) x.forEach((v) => numericValues(v, out));
  else if (x && typeof x === 'object') Object.values(x).forEach((v) => numericValues(v, out));
  return out;
}

/**
 * Grounding check.
 * Money: each $ amount must equal a number VALUE returned by a tool. (The first version matched
 * text, so a fake "$5" passed because "5" appears in phone numbers. Fixed.)
 * Phone numbers: must appear in tool output as text.
 */
export function checkGrounding(answer: string, toolOutputs: unknown[]): string[] {
  const values = numericValues(toolOutputs);
  const evidence = JSON.stringify(toolOutputs);
  const bad: string[] = [];
  for (const m of answer.match(/\$\d[\d,]*(\.\d+)?/g) ?? []) {
    if (!values.has(Number(m.slice(1).replace(/,/g, '')))) bad.push(m);
  }
  for (const m of answer.match(/\d-\d{3}-\d{3}-\d{4}|\b\d{3}-\d{3}-\d{4}\b/g) ?? []) {
    if (!evidence.includes(m)) bad.push(m);
  }
  return bad;
}

export async function askAgent(
  ctx: ToolContext,
  question: string,
  opts: { localHour?: number; forceRules?: boolean } = {},
): Promise<AgentAnswer> {
  const trace: TraceStep[] = [];

  // Guardrail runs BEFORE any model or tool: emergencies never wait on an LLM.
  if (EMERGENCY.test(question)) {
    trace.push({ step: 'guardrail:emergency', ms: 0, ok: true });
    return {
      answer: 'This sounds like an emergency. Call 911 now or go to the nearest emergency room.',
      brain: 'rules', sources: ['guardrail'], grounded: true, ungrounded: [], trace,
    };
  }

  const useClaude = !!process.env.ANTHROPIC_API_KEY && !opts.forceRules;
  const result = useClaude
    ? await claudeBrain(ctx, question, opts.localHour, trace)
    : await rulesBrain(ctx, question, opts.localHour, trace);

  const ungrounded = checkGrounding(result.answer, result.toolOutputs);
  trace.push({ step: 'grounding_check', input: { ungrounded }, ms: 0, ok: ungrounded.length === 0 });

  return {
    answer: ungrounded.length === 0
      ? result.answer
      // Never show a member a number we cannot back up. Fall back to a safe answer.
      : 'I could not verify some details of your plan right now. Please call the nurse line on your member card.',
    brain: useClaude ? 'claude' : 'rules',
    sources: result.sources,
    grounded: ungrounded.length === 0,
    ungrounded,
    trace,
  };
}

// ---------------- Rule-based brain ----------------
function pickKinds(q: string): { kinds: string[]; planOnly: boolean } {
  const s = q.toLowerCase();
  if (/deductible/.test(s)) return { kinds: [], planOnly: true };
  if (/fever|sick|vomit|cough|ear ?ache|rash|throw(ing)? up/.test(s)) return { kinds: ['nurse_line', 'telehealth', 'urgent_care', 'er'], planOnly: false };
  if (/\ber\b|emergency room|emergency/.test(s)) return { kinds: ['er'], planOnly: false };
  if (/urgent/.test(s)) return { kinds: ['urgent_care'], planOnly: false };
  if (/video|telehealth|virtual|online doctor/.test(s)) return { kinds: ['telehealth'], planOnly: false };
  if (/nurse/.test(s)) return { kinds: ['nurse_line'], planOnly: false };
  return { kinds: ['nurse_line', 'telehealth', 'urgent_care'], planOnly: false };
}

type Patient =
  | { type: 'self'; person: Person }
  | { type: 'dependent'; person: Person }
  | { type: 'ambiguous'; candidates: Person[] }
  | { type: 'no_match'; asked: 'child' | 'spouse' };

/** Who is the question about? A name wins; then "son/daughter/kid" or "wife/husband". */
export function resolvePatient(q: string, family: Family): Patient {
  const named = family.dependents.filter((d) => new RegExp(`\\b${d.firstName.replace(/[^A-Za-z]/g, '')}\\b`, 'i').test(q));
  if (named.length === 1) return { type: 'dependent', person: named[0] };
  if (SPOUSE_WORDS.test(q)) {
    const sp = family.dependents.filter((d) => d.relationship === 'spouse');
    return sp.length === 1 ? { type: 'dependent', person: sp[0] } : { type: 'no_match', asked: 'spouse' };
  }
  if (CHILD_WORDS.test(q)) {
    const kids = family.dependents.filter((d) => d.relationship === 'child');
    if (kids.length === 1) return { type: 'dependent', person: kids[0] };
    if (kids.length > 1) return { type: 'ambiguous', candidates: kids };
    return { type: 'no_match', asked: 'child' };
  }
  return { type: 'self', person: family.subscriber };
}

async function rulesBrain(ctx: ToolContext, question: string, localHour: number | undefined, trace: TraceStep[]) {
  const toolOutputs: unknown[] = [];
  const sources: string[] = [];
  const use = async <T>(name: string, input: unknown, fn: () => Promise<T>) => {
    const out = await traced(trace, `tool:${name}`, input, fn);
    toolOutputs.push(out);
    sources.push(name);
    return out;
  };

  const plan = await use('get_member_plan', {}, () => getMemberPlan(ctx));
  if (!plan) {
    return { answer: 'I could not find active coverage for you yet. If you just enrolled, coverage may still be processing.', sources, toolOutputs };
  }

  // 1. Who is sick?
  const family = await use('get_family', {}, () => getFamily(ctx));
  if (!family) return { answer: 'I could not find your member record.', sources, toolOutputs };
  const patient = resolvePatient(question, family);

  if (patient.type === 'ambiguous') {
    const names = patient.candidates.map((c) => c.firstName);
    return {
      answer: `I see ${names.length} children on your plan: ${names.slice(0, -1).join(', ')} and ${names.at(-1)}. Who is sick? Reply with their name.`,
      sources, toolOutputs,
    };
  }
  const person = patient.type === 'self' || patient.type === 'dependent' ? patient.person : family.subscriber;
  const prefix = patient.type === 'no_match'
    ? `I don't see your ${patient.asked} on your plan, so these costs are for you. Add them as a dependent in the app to check their coverage.\n`
    : '';

  // 2. Are they covered?
  if (!person.covered) {
    return {
      answer: `${person.firstName} is ${person.age}, so ${person.firstName} is no longer covered as a dependent on ${plan.planName}. ` +
        'Children are covered until age 26. Please contact your HR team about other coverage options.',
      sources, toolOutputs,
    };
  }

  // 3. Where are they on the deductible?
  const acc = await use('get_accumulators', { patientId: person.id }, () => getAccumulators(ctx, { patientId: person.id }));
  const isDependent = patient.type === 'dependent';
  const deductibleLine = acc
    ? isDependent
      ? `Your family has met $${acc.familyMet} of the $${acc.familyDeductible} family deductible, and ${person.firstName} has met $${acc.personMet} of $${acc.deductible}.`
      : `You have met $${acc.personMet} of your $${acc.deductible} deductible (family: $${acc.familyMet} of $${acc.familyDeductible}).`
    : '';

  const { kinds, planOnly } = pickKinds(question);
  if (planOnly) {
    return {
      answer: `${prefix}Your ${plan.planName} deductible is $${plan.benefits.deductible} per person and $${plan.benefits.family_deductible} per family. ${deductibleLine}`.trim(),
      sources, toolOutputs,
    };
  }

  // 4. What is open, in network, and what will it cost THIS person?
  const lateNight = localHour !== undefined && (localHour >= 21 || localHour < 7);
  const providers = await use('find_providers', { kinds, open24hOnly: lateNight }, () => findProviders(ctx, { kinds, open24hOnly: lateNight }));
  const estimates = await use('estimate_costs', { patientId: person.id, kinds: kinds.map((k) => KIND_TO_COPAY[k]) }, () =>
    estimateCosts(ctx, { patientId: person.id, kinds: kinds.map((k) => KIND_TO_COPAY[k]) }));

  const header = isDependent ? `${person.firstName} is covered as a dependent on ${plan.planName}. ` : '';
  const showDeductible = plan.benefits.copays_after_deductible ? deductibleLine : '';
  const intro = `${prefix}${header}${showDeductible}`.trim();
  const body = composeOptions(plan, providers, estimates, kinds, lateNight);
  return { answer: intro ? `${intro}\n${body}` : body, sources, toolOutputs };
}

function costText(e: Estimate | undefined, copay: number | undefined): string {
  if (!e) return copay !== undefined ? `, copay $${copay}` : '';
  if (e.basis === 'copay') return `, copay $${e.copay}`;
  if (e.basis === 'deductible') return `, you pay about $${e.youPay} (deductible not met yet; copay $${e.copay} after deductible)`;
  return `, you pay about $${e.youPay} (this visit finishes the deductible; copay $${e.copay} after that)`;
}

function composeOptions(plan: MemberPlan, providers: Provider[], estimates: Estimate[], kinds: string[], lateNight: boolean): string {
  if (providers.length === 0) return `I could not find an in-network option for that on ${plan.planName}. Please call the number on your member card.`;
  const lines = [`Here are your in-network options on ${plan.planName}${lateNight ? ' that are open right now' : ''}:`];
  let n = 1;
  for (const kind of kinds) {
    const key = KIND_TO_COPAY[kind];
    for (const p of providers.filter((x) => x.kind === kind)) {
      const note = plan.benefits.notes[key];
      lines.push(
        `${n++}. ${KIND_LABEL[kind]}: ${p.name}, ${p.phone}${p.open24h ? ', open 24 hours' : ''}` +
          costText(estimates.find((e) => e.service === key), plan.benefits.copays[key]) + (note ? `. ${note}` : ''),
      );
    }
  }
  lines.push('If symptoms get worse, such as trouble breathing or a stiff neck, call 911.');
  return lines.join('\n');
}

// ---------------- Claude brain ----------------
async function runTool(ctx: ToolContext, name: string, input: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'get_member_plan': return getMemberPlan(ctx);
    case 'get_family': return getFamily(ctx);
    case 'get_accumulators': return getAccumulators(ctx, input as { patientId: string });
    case 'estimate_costs': return estimateCosts(ctx, input as { patientId: string; kinds: string[] });
    case 'find_providers': return findProviders(ctx, input as { kinds: string[]; open24hOnly?: boolean });
    default: return { error: `unknown tool ${name}` };
  }
}

async function claudeBrain(ctx: ToolContext, question: string, localHour: number | undefined, trace: TraceStep[]) {
  const client = new Anthropic();
  const toolOutputs: unknown[] = [];
  const sources: string[] = [];
  const system =
    'You are a health benefits assistant. Answer ONLY using facts returned by tools. ' +
    'Never guess a copay, cost, phone number, or provider. If tools do not have it, say so. ' +
    'If the question is about a family member, call get_family and use that person\'s id as patientId. ' +
    'If it is unclear which family member, ask. Use estimate_costs for what they will pay. ' +
    `The member's local hour is ${localHour ?? 'unknown'}; after 21 or before 7, prefer providers open 24 hours. ` +
    'Keep answers short, numbered, and include costs and phone numbers.';

  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: question }];

  for (let turn = 0; turn < 6; turn++) {
    const t0 = performance.now();
    const res = await client.messages.create({
      model: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-5-5',
      max_tokens: 800,
      system,
      tools: toolSchemas,
      messages,
    });
    trace.push({ step: `model:turn_${turn}`, ms: Math.round(performance.now() - t0), ok: true });

    if (res.stop_reason !== 'tool_use') {
      const text = res.content.filter((b) => b.type === 'text').map((b) => (b as Anthropic.TextBlock).text).join('\n');
      return { answer: text, sources, toolOutputs };
    }

    messages.push({ role: 'assistant', content: res.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of res.content) {
      if (block.type !== 'tool_use') continue;
      const out = await traced(trace, `tool:${block.name}`, block.input, () => runTool(ctx, block.name, block.input as Record<string, unknown>));
      toolOutputs.push(out);
      sources.push(block.name);
      results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out) });
    }
    messages.push({ role: 'user', content: results });
  }
  return { answer: 'Sorry, I could not finish that request.', sources, toolOutputs };
}
