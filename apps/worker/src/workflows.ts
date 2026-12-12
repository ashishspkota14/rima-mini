// WORKFLOW = the durable business process. Temporal records every step in its history,
// so if the worker crashes or the server restarts, the workflow resumes exactly where it left off.
//
// RULE: workflow code must be DETERMINISTIC. No database calls, no fetch, no Math.random(),
// no Date.now() here. Anything that touches the outside world goes in an activity.
import { condition, defineQuery, defineSignal, log, proxyActivities, setHandler } from '@temporalio/workflow';
import type { Duration } from '@temporalio/common';
import type { EnrollmentInput, EnrollmentStatus } from '@rima/shared';
import type * as activities from './activities.js';

const { checkEligibility, createCoverage, setStatus } = proxyActivities<typeof activities>({
  startToCloseTimeout: '30 seconds',
  retry: { initialInterval: '1 second', backoffCoefficient: 2, maximumAttempts: 5 },
});

// Separate settings for the flaky SMS call: more attempts, capped backoff.
const { sendWelcomeMessage } = proxyActivities<typeof activities>({
  startToCloseTimeout: '10 seconds',
  retry: { initialInterval: '1 second', backoffCoefficient: 2, maximumInterval: '10 seconds', maximumAttempts: 10 },
});

/** SIGNAL: an outside event pushed INTO a running workflow (HR uploaded the documents). */
export const documentsVerified = defineSignal<[{ verifiedBy: string }]>('documentsVerified');
/** QUERY: read the workflow's in-memory state from outside, without changing it. */
export const statusQuery = defineQuery<EnrollmentStatus>('status');

export async function enrollmentWorkflow(input: EnrollmentInput): Promise<EnrollmentStatus> {
  let status: EnrollmentStatus = 'started';
  let verifiedBy: string | undefined;

  setHandler(statusQuery, () => status);
  setHandler(documentsVerified, ({ verifiedBy: who }) => {
    verifiedBy = who;
  });

  const update = async (next: EnrollmentStatus, detail?: string) => {
    status = next;
    await setStatus(input, next, detail);
  };

  // 1. Eligibility
  const eligibility = await checkEligibility(input);
  if (!eligibility.eligible) {
    await update('rejected', eligibility.reason);
    return status;
  }
  await update('eligible');

  // 2. Create coverage (idempotent)
  await createCoverage(input);
  await update('coverage_created');

  // 3. Welcome SMS (flaky on purpose; Temporal retries with backoff)
  const receipt = await sendWelcomeMessage(input);
  log.info('welcome sent', { receipt });

  // 4. Wait for documents. This can wait DAYS and costs nothing while waiting.
  await update('awaiting_documents', `Waiting up to ${input.documentsTimeout} for documents`);
  const gotDocs = await condition(() => verifiedBy !== undefined, input.documentsTimeout as Duration);

  if (gotDocs) {
    await update('active', `Documents verified by ${verifiedBy}`);
  } else {
    await update('expired', 'Documents were not received in time');
  }
  return status;
}
