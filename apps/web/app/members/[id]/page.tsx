'use client';
// MEMBER PAGE: family, deductible progress, and what each person would pay.
// The numbers come from the SAME functions the agent calls, so the app and the agent always agree.
import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { api, useTenant } from '@/lib/api';

interface Person { id: string; firstName: string; relationship: string; age: number; covered: boolean }
interface Acc { personMet: number; familyMet: number; deductible: number; familyDeductible: number; remaining: number }
interface Est { service: string; youPay: number; copay: number; basis: string }
interface Summary {
  plan: { planName: string; benefits: { copays_after_deductible: boolean } };
  people: { person: Person; accumulators: Acc | null; estimates: Est[] }[];
}

const LABEL: Record<string, string> = { nurse_line: 'Nurse line', telehealth: 'Video visit', urgent_care: 'Urgent care', er: 'Emergency room', primary_care: 'Doctor visit' };
const BASIS: Record<string, string> = { copay: 'copay', deductible: 'deductible not met: full price', 'deductible+copay': 'finishes deductible + copay' };

function Bar({ value, max }: { value: number; max: number }) {
  const pct = Math.min(100, Math.round((value / Math.max(1, max)) * 100));
  return (
    <div style={{ background: '#e5e7eb', borderRadius: 6, height: 10, width: '100%' }}>
      <div style={{ background: 'var(--brand)', width: `${pct}%`, height: 10, borderRadius: 6 }} />
    </div>
  );
}

export default function MemberPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [tenant] = useTenant();
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(0);
  const [dep, setDep] = useState({ firstName: '', lastName: '', dob: '2020-03-01', relationship: 'child' });
  const [claim, setClaim] = useState({ patientId: '', service: 'primary_care', deductibleApplied: 150 });

  const load = useCallback(() => {
    api<Summary>(tenant, `/t/members/${id}/summary`).then((r) => { setS(r); setError(''); }).catch((e) => setError(e.message));
  }, [id, tenant]);
  useEffect(load, [load]);

  async function addDependent(e: React.FormEvent) {
    e.preventDefault();
    try { await api(tenant, `/t/members/${id}/dependents`, { method: 'POST', body: JSON.stringify(dep) }); setDep({ ...dep, firstName: '' }); load(); }
    catch (err) { setError((err as Error).message); }
  }
  async function addClaim(e: React.FormEvent) {
    e.preventDefault();
    const patientId = claim.patientId || s?.people[0].person.id;
    try { await api(tenant, `/t/members/${id}/claims`, { method: 'POST', body: JSON.stringify({ ...claim, patientId }) }); load(); }
    catch (err) { setError((err as Error).message); }
  }

  if (error && !s) return <p className="err">{error}</p>;
  if (!s) return <p>Loading...</p>;
  const family = s.people.find((p) => p.accumulators)?.accumulators;
  const current = s.people[selected];

  return (
    <>
      <div className="card">
        <h2>{s.people[0].person.firstName}&apos;s family on {s.plan.planName}</h2>
        {family && (
          <>
            <p style={{ margin: '4px 0' }}>Family deductible: <b>${family.familyMet}</b> of ${family.familyDeductible} met</p>
            <Bar value={family.familyMet} max={family.familyDeductible} />
          </>
        )}
        <table style={{ marginTop: 16 }}>
          <thead><tr><th>Name</th><th>Relationship</th><th>Age</th><th>Covered</th><th>Deductible met</th></tr></thead>
          <tbody>{s.people.map((p, i) => (
            <tr key={p.person.id} onClick={() => setSelected(i)} style={{ cursor: 'pointer', background: i === selected ? '#eef2ff' : undefined }}>
              <td>{p.person.firstName}</td><td>{p.person.relationship}</td><td>{p.person.age}</td>
              <td>{p.person.covered ? 'yes' : <span className="err">no (26+)</span>}</td>
              <td>{p.accumulators ? `$${p.accumulators.personMet} of $${p.accumulators.deductible}` : '-'}</td>
            </tr>))}
          </tbody>
        </table>
        <p style={{ fontSize: 13 }}><Link href={`/ask?member=${id}`}>Ask the agent about this family &rarr;</Link></p>
      </div>

      <div className="card">
        <h3>What {current.person.firstName} would pay today</h3>
        {!current.person.covered ? <p className="err">{current.person.firstName} is not covered.</p> : (
          <table>
            <thead><tr><th>Care</th><th>You pay</th><th>Why</th></tr></thead>
            <tbody>{current.estimates.map((e) => (
              <tr key={e.service}><td>{LABEL[e.service] ?? e.service}</td><td><b>${e.youPay}</b></td><td>{BASIS[e.basis]} (copay ${e.copay})</td></tr>
            ))}</tbody>
          </table>
        )}
        <p style={{ fontSize: 12, color: '#666' }}>Click a person above to switch. The agent uses these exact numbers.</p>
      </div>

      <div className="card">
        <h3>Add a dependent</h3>
        <form onSubmit={addDependent}>
          <label>First name</label><input value={dep.firstName} onChange={(e) => setDep({ ...dep, firstName: e.target.value })} required />
          <label>Last name</label><input value={dep.lastName} onChange={(e) => setDep({ ...dep, lastName: e.target.value })} required />
          <label>Date of birth</label><input type="date" value={dep.dob} onChange={(e) => setDep({ ...dep, dob: e.target.value })} required />
          <label>Relationship</label>
          <select value={dep.relationship} onChange={(e) => setDep({ ...dep, relationship: e.target.value })}>
            <option value="child">Child</option><option value="spouse">Spouse</option>
          </select>
          <button>Add dependent</button>
        </form>
      </div>

      <div className="card">
        <h3>Add a claim (moves the deductible)</h3>
        <p style={{ fontSize: 13 }}>In real life claims come from the insurer. Here you add one to see costs change.</p>
        <form onSubmit={addClaim}>
          <label>Who</label>
          <select value={claim.patientId} onChange={(e) => setClaim({ ...claim, patientId: e.target.value })}>
            {s.people.filter((p) => p.person.covered).map((p) => <option key={p.person.id} value={p.person.id}>{p.person.firstName}</option>)}
          </select>
          <label>Service</label>
          <select value={claim.service} onChange={(e) => setClaim({ ...claim, service: e.target.value })}>
            {Object.entries(LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <label>Amount counted toward the deductible ($)</label>
          <input type="number" min={0} value={claim.deductibleApplied} onChange={(e) => setClaim({ ...claim, deductibleApplied: Number(e.target.value) })} />
          <button>Add claim</button>
        </form>
        {error && <p className="err">{error}</p>}
      </div>
    </>
  );
}
