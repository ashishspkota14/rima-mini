// Workflow tests use Temporal's TIME-SKIPPING test server: a 7 day wait runs in milliseconds.
// Activities are mocked, so these tests need no database.
// First run downloads the Temporal test server binary (needs internet).
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EnrollmentInput } from '@rima/shared';
import { documentsVerified, enrollmentWorkflow } from '../src/workflows.js';

let env: TestWorkflowEnvironment;
beforeAll(async () => { env = await TestWorkflowEnvironment.createTimeSkipping(); });
afterAll(async () => { await env?.teardown(); });

const input: EnrollmentInput = {
  tenantId: 'acme-health', enrollmentId: 'e1', memberId: 'm1', planId: 'acme-ppo',
  dob: '1990-01-01', documentsTimeout: '7 days',
};

function makeWorker(eligible: boolean, statuses: string[], smsFailures = 0) {
  let smsCalls = 0;
  return Worker.create({
    connection: env.nativeConnection,
    taskQueue: 'test',
    workflowsPath: fileURLToPath(new URL('../src/workflows.ts', import.meta.url)),
    activities: {
      checkEligibility: async () => (eligible ? { eligible: true } : { eligible: false, reason: 'no plan' }),
      createCoverage: async () => {},
      sendWelcomeMessage: async () => {
        smsCalls++;
        if (smsCalls <= smsFailures) throw new Error('SMS provider timeout');
        return 'ok';
      },
      setStatus: async (_i: EnrollmentInput, s: string) => { statuses.push(s); },
    },
  });
}

describe('enrollmentWorkflow', () => {
  it('activates when documents are verified, even after SMS failures', async () => {
    const statuses: string[] = [];
    const worker = await makeWorker(true, statuses, 2);
    const result = await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(enrollmentWorkflow, { args: [input], taskQueue: 'test', workflowId: 'wf-happy' });
      // wait until it is waiting for documents, then signal
      while (!statuses.includes('awaiting_documents')) await new Promise((r) => setTimeout(r, 50));
      await handle.signal(documentsVerified, { verifiedBy: 'hr@acme.com' });
      return handle.result();
    });
    expect(result).toBe('active');
    expect(statuses).toEqual(['eligible', 'coverage_created', 'awaiting_documents', 'active']);
  });

  it('expires after the timeout when no documents arrive (7 days skipped instantly)', async () => {
    const statuses: string[] = [];
    const worker = await makeWorker(true, statuses);
    const result = await worker.runUntil(
      env.client.workflow.execute(enrollmentWorkflow, { args: [input], taskQueue: 'test', workflowId: 'wf-expire' }),
    );
    expect(result).toBe('expired');
  });

  it('rejects ineligible members without creating coverage', async () => {
    const statuses: string[] = [];
    const worker = await makeWorker(false, statuses);
    const result = await worker.runUntil(
      env.client.workflow.execute(enrollmentWorkflow, { args: [input], taskQueue: 'test', workflowId: 'wf-reject' }),
    );
    expect(result).toBe('rejected');
    expect(statuses).toEqual(['rejected']);
  });
});
