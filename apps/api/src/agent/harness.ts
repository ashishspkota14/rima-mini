// AGENT HARNESS = the loop around the model: decide which tools to call, call them,
// trace every step, build the answer ONLY from tool results, then check grounding.
//
// Two "brains":
//   - Claude (if ANTHROPIC_API_KEY is set): the model picks tools with tool use.
//   - Rule-based planner (default): keyword routing. Same tools, same tracing, same grounding check.
// The harness, tools, guardrails and evals do not change when you swap the brain. That is the point.
import Anthropic from '@anthropic-ai/sdk';
import { findProviders, getMemberPlan, toolSchemas, type MemberPlan, type Provider, type ToolContext } from './tools.js';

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

/** Grounding check: numbers that matter (money, phone numbers) must come from tool output. */
export function checkGrounding(answer: string, toolOutputs: unknown[]): string[] {
  const evidence = JSON.stringify(toolOutputs);
  const facts = [
    ...(answer.match(/\$\d[\d,]*/g) ?? []).map((m) => ({ shown: m, raw: m.slice(1).replace(/,/g, '') })),
    ...(answer.match(/\d{1}-\d{3}-\d{3}-\d{4}|\d{3}-\d{3}-\d{4}/g) ?? []).map((m) => ({ shown: m, raw: m })),
  ];
  return facts.filter((f) => !evidence.includes(f.raw)).map((f) => f.shown);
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

async function rulesBrain(ctx: ToolContext, question: string, localHour: number | undefined, trace: TraceStep[]) {
  const toolOutputs: unknown[] = [];
  const plan = await traced(trace, 'tool:get_member_plan', {}, () => getMemberPlan(ctx));
  toolOutputs.push(plan);
  if (!plan) {
    return { answer: 'I could not find active coverage for you yet. If you just enrolled, coverage may still be processing.', sources: ['get_member_plan'], toolOutputs };
  }

  const { kinds, planOnly } = pickKinds(question);
  if (planOnly) {
    return { answer: `Your ${plan.planName} deductible is $${plan.benefits.deductible}.`, sources: ['get_member_plan'], toolOutputs };
  }

  const lateNight = localHour !== undefined && (localHour >= 21 || localHour < 7);
  const providers = await traced(trace, 'tool:find_providers', { kinds, open24hOnly: lateNight }, () =>
    findProviders(ctx, { kinds, open24hOnly: lateNight }),
  );
  toolOutputs.push(providers);

  return { answer: composeAnswer(plan, providers, kinds, lateNight), sources: ['get_member_plan', 'find_providers'], toolOutputs };
}

function composeAnswer(plan: MemberPlan, providers: Provider[], kinds: string[], lateNight: boolean): string {
  if (providers.length === 0) return `I could not find an in-network option for that on ${plan.planName}. Please call the number on your member card.`;
  const lines = [`Here are your in-network options on ${plan.planName}${lateNight ? ' that are open right now' : ''}:`];
  let n = 1;
  for (const kind of kinds) {
    for (const p of providers.filter((x) => x.kind === kind)) {
      const copay = plan.benefits.copays[KIND_TO_COPAY[kind]];
      const note = plan.benefits.notes[KIND_TO_COPAY[kind]];
      lines.push(
        `${n++}. ${KIND_LABEL[kind]}: ${p.name}, ${p.phone}${p.open24h ? ', open 24 hours' : ''}` +
          (copay !== undefined ? `, copay $${copay}` : '') + (note ? `. ${note}` : ''),
      );
    }
  }
  lines.push('If symptoms get worse, such as trouble breathing or a stiff neck, call 911.');
  return lines.join('\n');
}

// ---------------- Claude brain ----------------
async function claudeBrain(ctx: ToolContext, question: string, localHour: number | undefined, trace: TraceStep[]) {
  const client = new Anthropic();
  const toolOutputs: unknown[] = [];
  const sources: string[] = [];
  const system =
    'You are a health benefits assistant. Answer ONLY using facts returned by tools. ' +
    'Never guess a copay, phone number, or provider. If tools do not have it, say so. ' +
    `The member's local hour is ${localHour ?? 'unknown'}; after 21 or before 7, prefer providers open 24 hours. ` +
    'Keep answers short, numbered, and include copays and phone numbers.';

  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: question }];

  for (let turn = 0; turn < 5; turn++) {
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
      const out =
        block.name === 'get_member_plan'
          ? await traced(trace, 'tool:get_member_plan', {}, () => getMemberPlan(ctx))
          : await traced(trace, 'tool:find_providers', block.input, () =>
              findProviders(ctx, block.input as { kinds: string[]; open24hOnly?: boolean }));
      toolOutputs.push(out);
      sources.push(block.name);
      results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out) });
    }
    messages.push({ role: 'user', content: results });
  }
  return { answer: 'Sorry, I could not finish that request.', sources, toolOutputs };
}
