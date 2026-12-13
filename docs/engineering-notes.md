# Engineering Notes

Findings from building and testing the platform: what was verified, what broke, why, and what changed.

---

## 1. Verification log

| Scenario | Purpose | Result |
|---|---|---|
| Enrollment end to end | Confirm each workflow step persists and is visible in the app and in Temporal | Passed: started → eligible → coverage_created → awaiting_documents → active |
| Documents-verified signal | Resume a paused workflow from an external event | Passed: workflow resumed and completed |
| Worker stopped mid-enrollment, signal sent while down, worker restarted | Durability across crashes and deploys | Passed: signal was held; workflow resumed at the same step with no repeated side effects |
| No documents before the deadline | Durable timeout | Passed: enrollment marked `expired` with the reason recorded |
| Same question at 21:00 and 14:00 | Time-aware provider filtering | Passed: providers that are closed at night are excluded |
| Same question, HDHP vs PPO member | Answers grounded in the member's own plan | Passed: different costs per plan |
| Emergency phrasing | Guardrail runs before tools or model | Passed: 911 guidance in 0 ms, no tool calls |
| Audit log review | Purpose-of-use trail for every data access | Passed: actor, member, purpose, and action recorded |
| Cross-tenant API request | Tenant isolation | **Failed, then fixed** (Finding A) |
| Copay values altered in the answer | Grounding check blocks unverified numbers | **Partially passed, then fixed** (Finding C) |
| Evals before and after a deliberate regression | Detect quality regressions before release | Passed: failures detected, pass rate restored after revert |
| SMS from a known number, unknown number, other tenant's number | Channel parity and isolation | Passed |
| Dependent questions: one child, two children, child aged 26+ | Family coverage and disambiguation | Passed: correct child, asks which child when ambiguous, aged-out child not covered |
| Family deductible progress | Accumulators derived from claims, embedded deductible | Passed: app page and agent show identical figures |

---

## 2. Findings

### Finding A: Row level security bypassed by a superuser connection

- **Symptom.** A request scoped to tenant `blue-river` returned audit rows belonging to `acme-health`.
- **Root cause.** The Docker Postgres image makes `POSTGRES_USER` a superuser. Superusers bypass row level
  security entirely, even on tables with `FORCE ROW LEVEL SECURITY`. The policies were correct; the
  connection role made them irrelevant.
- **How it was isolated.** A direct API call with the tenant header reproduced the leak without the web app,
  ruling out the front end. Querying `pg_roles` confirmed `rolsuper = true` for the connection role.
- **Fix.** The application connects as `app_user` (`NOSUPERUSER NOBYPASSRLS`) with only the table grants it
  needs. Schema setup still runs as the administrative role.
- **Prevention.** A regression test asserts the application role cannot bypass RLS and that a query with no
  tenant set returns zero rows.

### Finding B: Tenant race on page load

- **Symptom.** After switching tenants, pages occasionally showed the previous tenant's data or a stale
  "Not found".
- **Root cause.** The client initialized with a default tenant, issued a request, then read the saved tenant
  and issued a second request. Whichever response arrived last won, and errors from the first request were
  never cleared.
- **Fix.** The tenant is read before the first request is made, and successful responses clear prior errors.
- **Note.** The API was correct throughout; verifying at the API layer separated a display bug from a data
  isolation bug.

### Finding C: Grounding check matched digits as text

- **Symptom.** With copays deliberately altered, `$50`, `$125`, and `$805` were blocked, but a fabricated
  `$5` copay passed.
- **Root cause.** The check looked for the digits anywhere in the serialized tool output, and `5` appears in
  provider phone numbers.
- **Fix.** Each dollar amount must equal a numeric value returned by a tool. Phone numbers are still matched
  as text.
- **Prevention.** Unit test covering a fabricated `$5` alongside a phone number containing `5`.

### Finding D: Workflow start not atomic with the database write

- **Symptom.** With Temporal unavailable, the enrollment row was saved but no workflow started.
- **Fix.** The API marks the enrollment as failed with a reason and returns `503`, so nothing is silently stuck.
- **Planned.** Transactional outbox: write an outbox row in the same transaction and let a relay start the
  workflow with retries.

---

## 3. Lessons

1. **Test isolation from the outside.** Correct policies are not enough; the connection role, pooling, and
   session settings all affect whether they apply. Verify by requesting another tenant's data.
2. **Durable execution is about failure.** Temporal's value is that restarts, deploys, and long waits neither
   lose nor duplicate work. That depends on idempotent activities and deterministic workflow code.
3. **Most of an agent is ordinary engineering.** Scoped tools, guardrails that run first, grounding, traces,
   and evals carry the safety properties; the model is replaceable.
4. **Safety checks need adversarial tests.** The grounding check had a gap until it was tested with
   deliberately wrong output.
5. **One source of truth for business rules.** Coverage and cost math lives in one module used by both the
   app and the agent, so they cannot disagree.
6. **Keep channels thin.** Adding SMS required one adapter and no agent changes.
7. **Debug by layer.** Calling the API directly separated a front-end race from a data isolation problem.
