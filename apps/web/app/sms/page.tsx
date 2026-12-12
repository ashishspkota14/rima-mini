'use client';
// SMS SIMULATOR: sends the same form fields Twilio would send to /channels/sms,
// so you can test the SMS channel without a real phone number.
import { useEffect, useState } from 'react';
import { API, api, useTenant } from '@/lib/api';

interface Tenant { id: string; name: string; sms_number: string | null }
interface Msg { from: 'member' | 'agent'; text: string }

export default function SmsPage() {
  const [tenant] = useTenant();
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [from, setFrom] = useState('+13035551234');
  const [body, setBody] = useState('my kid has a fever what should I do');
  const [thread, setThread] = useState<Msg[]>([]);

  useEffect(() => { api<Tenant[]>(tenant, '/tenants').then(setTenants).catch(() => {}); }, [tenant]);
  const to = tenants.find((t) => t.id === tenant)?.sms_number ?? '';

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setThread((t) => [...t, { from: 'member', text: body }]);
    const res = await fetch(`${API}/channels/sms`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: from, To: to, Body: body }),
    });
    const xml = await res.text();
    const text = new DOMParser().parseFromString(xml, 'text/xml').querySelector('Message')?.textContent ?? xml;
    setThread((t) => [...t, { from: 'agent', text }]);
    setBody('');
  }

  return (
    <>
      <div className="card">
        <h2>Text the agent (SMS simulator)</h2>
        <p style={{ fontSize: 13 }}>
          Sends what Twilio would send. Enroll a member WITH a mobile number first, then text from that number.
          This company&apos;s SMS number: <b>{to || 'loading...'}</b>
        </p>
        <form onSubmit={send}>
          <label>From (member&apos;s phone)</label><input value={from} onChange={(e) => setFrom(e.target.value)} />
          <label>Message</label><input value={body} onChange={(e) => setBody(e.target.value)} required />
          <button disabled={!to}>Send text</button>
        </form>
      </div>
      {thread.length > 0 && (
        <div className="card">
          {thread.map((m, i) => (
            <div key={i} style={{ display: 'flex', justifyContent: m.from === 'member' ? 'flex-end' : 'flex-start', margin: '6px 0' }}>
              <pre style={{ maxWidth: '75%', margin: 0, background: m.from === 'member' ? 'var(--brand)' : '#e5e7eb', color: m.from === 'member' ? 'white' : '#111', borderRadius: 14 }}>{m.text}</pre>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
