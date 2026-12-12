'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, useTenant } from '@/lib/api';

interface Tenant { id: string; name: string; brand_color: string }

export default function Nav() {
  const [tenant, setTenant] = useTenant();
  const [tenants, setTenants] = useState<Tenant[]>([]);

  useEffect(() => { api<Tenant[]>(tenant, '/tenants').then(setTenants).catch(() => {}); }, [tenant]);
  // White-labeling: the brand color comes from the tenant row in the database
  useEffect(() => {
    const t = tenants.find((x) => x.id === tenant);
    if (t) document.documentElement.style.setProperty('--brand', t.brand_color);
  }, [tenant, tenants]);

  return (
    <nav>
      <Link href="/">Enroll</Link>
      <Link href="/enrollments">Enrollments</Link>
      <Link href="/ask">Ask the agent</Link>
      <Link href="/sms">Text the agent</Link>
      <Link href="/audit">Audit log</Link>
      <select value={tenant} onChange={(e) => { setTenant(e.target.value); location.reload(); }}>
        {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </nav>
  );
}
