// BENEFITS ENGINE: pure functions, no database, no AI.
// Rima's posting: "Model benefits precisely enough that a member reading the app and an agent
// answering a question reach the same correct answer." That only works if BOTH call this code.
import type { Benefits } from '@rima/shared';

export const DEPENDENT_AGE_LIMIT = 26; // children are covered as dependents until they turn 26

export interface Accumulators {
  deductible: number;        // individual deductible on the plan
  familyDeductible: number;
  personMet: number;         // this person's spending toward the deductible this year
  familyMet: number;         // whole family's spending this year
  personRemaining: number;
  familyRemaining: number;
  /** What this person still has to pay before copays start. EMBEDDED deductible:
   *  whichever runs out first, their own or the family's. */
  remaining: number;
}

export function computeAccumulators(b: Benefits, personMet: number, familyMet: number): Accumulators {
  const personRemaining = Math.max(0, b.deductible - personMet);
  const familyRemaining = Math.max(0, b.family_deductible - familyMet);
  return {
    deductible: b.deductible,
    familyDeductible: b.family_deductible,
    personMet,
    familyMet,
    personRemaining,
    familyRemaining,
    remaining: Math.min(personRemaining, familyRemaining),
  };
}

export type CostBasis =
  | 'copay'             // flat copay (PPO, or deductible already met)
  | 'deductible'        // deductible not met: pay the full allowed price
  | 'deductible+copay'; // this visit finishes the deductible, then the copay applies

export interface Estimate {
  service: string;
  youPay: number;
  copay: number;
  basis: CostBasis;
}

export function estimateCost(b: Benefits, acc: Accumulators, service: string): Estimate | null {
  const copay = b.copays[service];
  if (copay === undefined) return null;
  const allowed = b.allowed?.[service] ?? copay;

  if (!b.copays_after_deductible || allowed === 0 || acc.remaining === 0) {
    return { service, youPay: copay, copay, basis: 'copay' };
  }
  if (allowed <= acc.remaining) {
    return { service, youPay: allowed, copay, basis: 'deductible' };
  }
  // Pay what is left of the deductible, then the copay, but never more than the allowed price
  return { service, youPay: Math.min(allowed, acc.remaining + copay), copay, basis: 'deductible+copay' };
}

export function ageOn(dob: string | Date, today = new Date()): number {
  const d = new Date(dob);
  let age = today.getFullYear() - d.getFullYear();
  const m = today.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < d.getDate())) age--;
  return age;
}

export function isCoveredDependent(relationship: string, age: number): boolean {
  return relationship !== 'child' || age < DEPENDENT_AGE_LIMIT;
}
