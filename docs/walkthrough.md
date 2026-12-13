# Demo Walkthrough

A guided tour of each capability. Start all four processes first (see the README), then open
http://localhost:3000 with **Acme Health Benefits** selected.

---

## 1. Durable enrollment (Temporal)

1. **Enroll** a member on *Acme HDHP Saver* with a mobile number such as `+13035551234`.
2. The status page shows each step. Open the Temporal UI link to see the event history.
3. **Retries:** `sendWelcomeMessage` fails about half the time by design. Enroll a few members and look for
   attempt 2 or 3 in the Temporal UI.
4. **Durability:** while the status is `awaiting_documents`, stop the worker (Ctrl+C), click
   *mark documents verified*, then restart the worker. The workflow resumes and completes.
5. **Timeout:** set `DOCS_TIMEOUT=1 minute` in `.env`, restart the API, enroll, and take no action.
   The enrollment becomes `expired`.

## 2. Family, deductible, and cost

1. Open **Enrollments → Family** for an active member.
2. Add a child born in 2020. Add claims: $1,500 for the subscriber and $400 for the child.
3. Select the child to see the cost of each type of care and the reason (deductible, copay, or both).
4. Add claims until the family deductible is met: costs drop to the copay.
5. Add a child born in 1998: shown as not covered (dependents are covered until 26).

## 3. Agent

1. From the family page, open **Ask the agent about this family**.
2. Ask *"My son has a fever"* at hour 21, then at hour 14. Compare providers and costs with the family page.
3. Add a second child and ask *"my kid is sick"*: the agent asks which child.
4. Ask *"my son is not breathing"*: the emergency guardrail answers before any tool call.
5. Review the trace under each answer: every tool call, its input, timing, and the grounding result.

## 4. SMS channel

1. Open **Text the agent** and send from the member's mobile number.
2. Send from an unknown number: the account is not found.
3. Switch to *Blue River Employers* and text from the same number: the Acme member is not visible.

## 5. Tenant isolation and audit

1. Switch tenants: branding changes, and data from the other tenant is not visible.
2. Verify at the API layer:
   ```bash
   curl localhost:8787/t/admin/audit -H 'x-tenant-id: blue-river'
   ```
3. Open **Audit log**: every access with actor, purpose, and action.
4. Break-glass access requires a reason and is flagged in the audit log:
   ```bash
   curl localhost:8787/t/admin/members/<memberId> -H 'x-tenant-id: acme-health'          # 403
   curl localhost:8787/t/admin/members/<memberId> -H 'x-tenant-id: acme-health' \
     -H 'x-admin: support' -H 'x-break-glass-reason: Member called, identity verified'   # 200
   ```

## 6. Evals and grounding

1. Run `npm run evals`: 11 scenarios with pass rate and p95 latency.
2. In `apps/api/src/agent/harness.ts`, change `copay $${e.copay}` to `copay $${e.copay + 5}` and ask a question:
   the grounding check blocks the answer and the member receives a safe fallback. Run the evals to see the
   regression detected. Revert the change.
