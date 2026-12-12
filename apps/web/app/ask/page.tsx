'use client';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, useTenant } from '@/lib/api';

interface Answer { answer: string; brain: string; grounded: boolean; ungrounded: string[]; sources: string[]; trace: { step: string; ms: number; ok: boolean; input?: unknown }[] }

function Ask() {
  const [tenant] = useTenant();
  const params = useSearchParams();
  const [memberId, setMemberId] = useState(params.get('member') ?? '');
  const [question, setQuestion] = useState('My kid has a fever and it is 11pm. What should I do?');
  const [hour, setHour] = useState(new Date().getHours());
  const [a, setA] = useState<Answer | null>(null);
  const [error, setError] = useState('');

  async function ask(e: React.FormEvent) {
    e.preventDefault(); setError(''); setA(null);
    try { setA(await api<Answer>(tenant, '/t/agent/ask', { method: 'POST', body: JSON.stringify({ memberId, question, localHour: hour }) })); }
    catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="card">
        <h2>Ask the benefits agent</h2>
        <form onSubmit={ask}>
          <label>Member ID</label><input value={memberId} onChange={(e) => setMemberId(e.target.value)} placeholder="enroll someone first" />
          <label>Question</label><textarea rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} />
          <label>Member local hour (0-23)</label><input type="number" min={0} max={23} value={hour} onChange={(e) => setHour(Number(e.target.value))} />
          <button>Ask</button>
        </form>
        {error && <p className="err">{error}</p>}
      </div>
      {a && (
        <div className="card">
          <pre>{a.answer}</pre>
          <p>Brain: <b>{a.brain}</b> | Grounded: <b>{a.grounded ? 'yes' : `NO ${a.ungrounded.join(', ')}`}</b> | Sources: {a.sources.join(', ')}</p>
          <h4>Trace</h4>
          <table><tbody>{a.trace.map((t, i) => <tr key={i}><td>{t.step}</td><td>{t.ms} ms</td><td>{t.ok ? 'ok' : 'failed'}</td><td>{t.input ? JSON.stringify(t.input) : ''}</td></tr>)}</tbody></table>
        </div>
      )}
    </>
  );
}

export default function AskPage() {
  return <Suspense><Ask /></Suspense>;
}
