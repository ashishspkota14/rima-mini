// Shared code used by the API and the Temporal worker.
import pg from 'pg';
import { z } from 'zod';

export const TASK_QUEUE = 'enrollment';

// ---------- Types ----------
export const EnrollmentRequest = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dob must be YYYY-MM-DD'),
  planId: z.string().min(1),
  /** Optional mobile number in E.164 format so the member can text the agent. */
  phone: z.string().regex(/^\+[1-9]\d{7,14}$/, 'phone must look like +13035551234').optional().or(z.literal('')),
});
export type EnrollmentRequest = z.infer<typeof EnrollmentRequest>;

/** What the API hands to the workflow. Must be plain JSON (Temporal serializes it). */
export interface EnrollmentInput {
  tenantId: string;
  enrollmentId: string;
  memberId: string;
  planId: string;
  dob: string;
  /** How long to wait for documents. Short in dev so you can watch it expire. */
  documentsTimeout: string; // e.g. '2 minutes', '7 days'
}

export type EnrollmentStatus =
  | 'started' | 'eligible' | 'coverage_created' | 'awaiting_documents'
  | 'active' | 'rejected' | 'expired';

export interface Benefits {
  deductible: number;              // individual deductible
  family_deductible: number;       // the whole family together
  /** true (HDHP): you pay the full allowed price until the deductible is met, then the copay */
  copays_after_deductible: boolean;
  allowed: Record<string, number>; // typical negotiated price per service
  copays: Record<string, number>;
  notes: Record<string, string>;
}

// ---------- Database ----------
let pool: pg.Pool | undefined;
export function getPool(): pg.Pool {
  pool ??= new pg.Pool({
    connectionString: process.env.DATABASE_URL ?? 'postgres://app_user:app@localhost:5432/rima',
    max: 10, // connection pooling: reuse 10 connections instead of opening one per request
  });
  return pool;
}

/**
 * Run queries for ONE tenant inside a transaction.
 * set_config(..., true) is transaction-local, so Postgres RLS only shows that tenant's rows,
 * and the setting can never leak to the next request that reuses this pooled connection.
 */
export async function withTenant<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

/** Purpose-of-use audit: every read/write of member data records who, why, and what. */
export async function audit(
  c: pg.PoolClient,
  e: { tenantId: string; actor: string; memberId?: string; purpose: string; action: string; detail?: unknown },
) {
  await c.query(
    `insert into audit_log (tenant_id, actor, member_id, purpose, action, detail) values ($1,$2,$3,$4,$5,$6)`,
    [e.tenantId, e.actor, e.memberId ?? null, e.purpose, e.action, e.detail ? JSON.stringify(e.detail) : null],
  );
}
