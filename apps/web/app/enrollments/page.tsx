'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, useTenant } from '@/lib/api';

interface Row { id: string; status: string; plan_id: string; updated_at: string; member_id: string; first_name: string; last_name: string }

export default function EnrollmentsPage() {
  const [tenant] = useTenant();
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => { api<Row[]>(tenant, '/t/enrollments').then(setRows).catch(() => {}); }, [tenant]);
  return (
    <div className="card">
      <h2>Enrollments</h2>
      <table>
        <thead><tr><th>Name</th><th>Plan</th><th>Status</th><th>Updated</th><th></th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}>
            <td>{r.first_name} {r.last_name}</td><td>{r.plan_id}</td><td>{r.status}</td>
            <td>{new Date(r.updated_at).toLocaleString()}</td>
            <td><Link href={`/enrollments/${r.id}`}>Open</Link> · <Link href={`/members/${r.member_id}`}>Family</Link> · <Link href={`/ask?member=${r.member_id}`}>Ask</Link></td>
          </tr>))}
        </tbody>
      </table>
    </div>
  );
}
