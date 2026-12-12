'use client';
import { useEffect, useState } from 'react';
import { api, useTenant } from '@/lib/api';

interface Row { actor: string; member_id: string | null; purpose: string; action: string; detail: unknown; at: string }

export default function AuditPage() {
  const [tenant] = useTenant();
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => { api<Row[]>(tenant, '/t/admin/audit').then(setRows).catch(() => {}); }, [tenant]);
  return (
    <div className="card">
      <h2>Purpose-of-use audit log</h2>
      <p style={{ fontSize: 13 }}>Every read or write of member data: who, whose data, why, and when. Only this tenant&apos;s rows are visible (Postgres RLS).</p>
      <table>
        <thead><tr><th>When</th><th>Actor</th><th>Purpose</th><th>Action</th><th>Member</th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i} style={r.purpose === 'break_glass' ? { background: '#fee2e2' } : undefined}>
            <td>{new Date(r.at).toLocaleTimeString()}</td><td>{r.actor}</td><td>{r.purpose}</td><td>{r.action}</td><td>{r.member_id?.slice(0, 8)}</td>
          </tr>))}
        </tbody>
      </table>
    </div>
  );
}
