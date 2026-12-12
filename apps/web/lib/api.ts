'use client';
import { useState } from 'react';

export const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

function readTenant(): string {
  try {
    if (typeof window !== 'undefined') return localStorage.getItem('tenant') ?? 'acme-health';
  } catch {}
  return 'acme-health';
}

/** The selected tenant. Read once at start, so pages never fetch with the wrong tenant first. */
export function useTenant(): [string, (t: string) => void] {
  const [tenant, setTenant] = useState(readTenant);
  return [tenant, (t: string) => { setTenant(t); try { localStorage.setItem('tenant', t); } catch {} }];
}

export async function api<T>(tenant: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-tenant-id': tenant, ...(init?.headers ?? {}) },
  });
  const body = await res.json();
  if (!res.ok) {
    // Zod validation errors come back as objects; turn them into readable text
    const err = body.error;
    const msg = typeof err === 'string' ? err
      : err?.issues?.map((i: { path: string[]; message: string }) => `${i.path.join('.')}: ${i.message}`).join(', ')
      ?? JSON.stringify(body);
    throw new Error(msg);
  }
  return body as T;
}
