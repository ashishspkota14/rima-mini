// Pure deductible math. No database needed. These are the rules the app AND the agent share.
import { describe, expect, it } from 'vitest';
import type { Benefits } from '@rima/shared';
import { ageOn, computeAccumulators, estimateCost, isCoveredDependent } from '../src/benefits.js';

const hdhp: Benefits = {
  deductible: 3000, family_deductible: 6000, copays_after_deductible: true,
  allowed: { urgent_care: 180, er: 2200, telehealth: 79, nurse_line: 0 },
  copays: { urgent_care: 120, er: 800, telehealth: 45, nurse_line: 0 }, notes: {},
};
const ppo: Benefits = { ...hdhp, deductible: 500, family_deductible: 1000, copays_after_deductible: false, copays: { urgent_care: 40, er: 250, telehealth: 0, nurse_line: 0 } };

describe('accumulators (embedded family deductible)', () => {
  it('remaining is whichever runs out first, the person or the family', () => {
    expect(computeAccumulators(hdhp, 400, 1900).remaining).toBe(2600);   // person has more left than... family has 4100
    expect(computeAccumulators(hdhp, 400, 5800).remaining).toBe(200);    // family almost met, so person only owes 200
    expect(computeAccumulators(hdhp, 3500, 3500).remaining).toBe(0);     // person met their own
  });
});

describe('estimateCost', () => {
  it('HDHP before the deductible: pay the full allowed price', () => {
    const e = estimateCost(hdhp, computeAccumulators(hdhp, 0, 0), 'urgent_care');
    expect(e).toEqual({ service: 'urgent_care', youPay: 180, copay: 120, basis: 'deductible' });
  });
  it('HDHP when this visit finishes the deductible: remaining + copay, capped at allowed', () => {
    const acc = computeAccumulators(hdhp, 2950, 2950); // 50 left
    expect(estimateCost(hdhp, acc, 'urgent_care')).toEqual({ service: 'urgent_care', youPay: 170, copay: 120, basis: 'deductible+copay' });
    expect(estimateCost(hdhp, acc, 'telehealth')?.youPay).toBe(79); // 50 + 45 = 95, but never more than allowed 79
  });
  it('HDHP after the deductible: just the copay', () => {
    expect(estimateCost(hdhp, computeAccumulators(hdhp, 3000, 3000), 'er')?.youPay).toBe(800);
  });
  it('PPO: flat copay no matter the deductible', () => {
    expect(estimateCost(ppo, computeAccumulators(ppo, 0, 0), 'urgent_care')?.youPay).toBe(40);
  });
  it('free services stay free', () => {
    expect(estimateCost(hdhp, computeAccumulators(hdhp, 0, 0), 'nurse_line')?.youPay).toBe(0);
  });
});

describe('dependent eligibility', () => {
  it('children are covered until 26; spouses always', () => {
    const today = new Date('2026-12-12');
    expect(ageOn('2001-01-01', today)).toBe(25);
    expect(isCoveredDependent('child', 25)).toBe(true);
    expect(isCoveredDependent('child', 26)).toBe(false);
    expect(isCoveredDependent('spouse', 60)).toBe(true);
  });
});
