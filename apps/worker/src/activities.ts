// ACTIVITIES = the steps that touch the outside world (database, SMS, email, payer APIs).
// They can fail and Temporal will RETRY them. So every activity must be IDEMPOTENT:
// running it twice must give the same result as running it once.
import { ApplicationFailure, Context } from '@temporalio/activity';
import { audit, withTenant, type EnrollmentInput, type EnrollmentStatus } from '@rima/shared';

export async function checkEligibility(input: EnrollmentInput): Promise<{ eligible: boolean; reason?: string }> {
  return withTenant(input.tenantId, async (c) => {
    const plan = await c.query('select id from plans where id = $1', [input.planId]);
    if (plan.rowCount === 0) return { eligible: false, reason: `Plan ${input.planId} is not offered by this employer` };

    const dob = new Date(input.dob);
    if (Number.isNaN(dob.getTime()) || dob > new Date()) {
      return { eligible: false, reason: 'Date of birth is invalid or in the future' };
    }
    return { eligible: true };
  });
}

export async function createCoverage(input: EnrollmentInput): Promise<void> {
  await withTenant(input.tenantId, async (c) => {
    // ON CONFLICT DO NOTHING = idempotency. If this activity is retried after a crash,
    // we do not create a second coverage row.
    const res = await c.query(
      `insert into coverages (enrollment_id, tenant_id, member_id, plan_id, starts_on)
       values ($1, $2, $3, $4, date_trunc('month', now()) + interval '1 month')
       on conflict (enrollment_id) do nothing`,
      [input.enrollmentId, input.tenantId, input.memberId, input.planId],
    );
    if (res.rowCount === 1) {
      await audit(c, {
        tenantId: input.tenantId, actor: 'worker', memberId: input.memberId,
        purpose: 'enrollment', action: 'create_coverage', detail: { planId: input.planId },
      });
    }
  });
}

/**
 * Pretend to send a welcome SMS through a flaky provider.
 * It fails about half the time on purpose so you can watch Temporal retry it in the Web UI.
 */
export async function sendWelcomeMessage(input: EnrollmentInput): Promise<string> {
  const attempt = Context.current().info.attempt;
  const flakyRate = Number(process.env.FLAKY_RATE ?? 0.5);
  Context.current().log.info('sending welcome message', { attempt, enrollmentId: input.enrollmentId });

  if (Math.random() < flakyRate) {
    throw new Error(`SMS provider timeout (attempt ${attempt})`); // retryable
  }
  return `welcome-sent-on-attempt-${attempt}`;
}

export async function setStatus(input: EnrollmentInput, status: EnrollmentStatus, detail?: string): Promise<void> {
  await withTenant(input.tenantId, (c) =>
    c.query('update enrollments set status = $1, detail = $2, updated_at = now() where id = $3', [
      status, detail ?? null, input.enrollmentId,
    ]),
  );
}

/** Example of a NON-retryable failure: retrying will never fix bad data. */
export function badData(message: string): never {
  throw ApplicationFailure.nonRetryable(message, 'BadData');
}
