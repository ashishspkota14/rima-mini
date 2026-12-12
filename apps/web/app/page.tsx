'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, useTenant } from '@/lib/api';

interface Plan { id: string; name: string; benefits: { deductible: number } }

export default function EnrollPage() {
  const [tenant] = useTenant();
  const router = useRouter();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [form, setForm] = useState({ firstName: '', lastName: '', dob: '1990-01-01', planId: '', phone: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Plan[]>(tenant, '/t/plans').then((p) => { setPlans(p); setForm((f) => ({ ...f, planId: p[0]?.id ?? '' })); })
      .catch((e) => setError(String(e.message)));
  }, [tenant]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api<{ enrollmentId: string }>(tenant, '/t/enrollments', { method: 'POST', body: JSON.stringify(form) });
      router.push(`/enrollments/${r.enrollmentId}`);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="card">
      <h2>Enroll a member</h2>
      <form onSubmit={submit}>
        <label>First name</label><input value={form.firstName} onChange={set('firstName')} required />
        <label>Last name</label><input value={form.lastName} onChange={set('lastName')} required />
        <label>Date of birth</label><input type="date" value={form.dob} onChange={set('dob')} required />
        <label>Mobile phone (optional, lets the member text the agent)</label>
        <input value={form.phone} onChange={set('phone')} placeholder="+13035551234" />
        <label>Plan</label>
        <select value={form.planId} onChange={set('planId')}>
          {plans.map((p) => <option key={p.id} value={p.id}>{p.name} (deductible ${p.benefits.deductible})</option>)}
        </select>
        <button disabled={busy}>{busy ? 'Starting workflow...' : 'Start enrollment'}</button>
        {error && <p className="err">{error}</p>}
      </form>
    </div>
  );
}
