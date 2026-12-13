'use client';
import Link from 'next/link';
import { use, useEffect, useState } from 'react';
import { api, useTenant } from '@/lib/api';

interface Enrollment { id: string; member_id: string; plan_id: string; status: string; detail: string | null; liveStatus: string | null }
const FLOW = ['started', 'eligible', 'coverage_created', 'awaiting_documents', 'active'];

export default function EnrollmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [tenant] = useTenant();
  const [e, setE] = useState<Enrollment | null>(null);
  const [error, setError] = useState('');

  // Poll every 1.5s. (In production: websockets or server-sent events.)
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try { const r = await api<Enrollment>(tenant, `/t/enrollments/${id}`); if (!stop) { setE(r); setError(''); } } catch (err) { setError((err as Error).message); }
      if (!stop) setTimeout(tick, 1500);
    };
    tick();
    return () => { stop = true; };
  }, [id, tenant]);

  async function verify() {
    await api(tenant, `/t/enrollments/${id}/verify-documents`, { method: 'POST', body: JSON.stringify({ verifiedBy: 'hr@example.com' }) });
  }

  if (error) return <p className="err">{error}</p>;
  if (!e) return <p>Loading...</p>;
  const idx = FLOW.indexOf(e.status);
  const failed = e.status === 'rejected' || e.status === 'expired';

  return (
    <div className="card">
      <h2>Enrollment</h2>
      <div className="steps">
        {FLOW.map((s, i) => <span key={s} className={`step ${i < idx || e.status === 'active' ? 'done' : i === idx ? 'now' : ''}`}>{s}</span>)}
        {failed && <span className="step bad">{e.status}</span>}
      </div>
      <p>{e.detail}</p>
      <p style={{ fontSize: 13, color: '#666' }}>DB status: {e.status} | Live workflow query: {e.liveStatus ?? 'n/a'}</p>
      {e.status === 'awaiting_documents' && <button onClick={verify}>HR: mark documents verified (sends a Temporal signal)</button>}
      {e.status === 'active' && <p><Link href={`/members/${e.member_id}`}>Family and costs &rarr;</Link> · <Link href={`/ask?member=${e.member_id}`}>Ask the agent as this member &rarr;</Link></p>}
      <p style={{ fontSize: 13 }}>Watch it in the Temporal UI: <a href={`http://localhost:8233/namespaces/default/workflows/enrollment-${e.id}`} target="_blank">enrollment-{e.id.slice(0, 8)}...</a></p>
    </div>
  );
}
