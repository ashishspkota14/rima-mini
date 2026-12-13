# Rima Mini

A small, working copy of the kind of system Rima builds: an AI benefits agent that answers
members from **their own plan**, plus a **durable enrollment workflow**, on Rima's stack.

| Rima stack / job description item | Where it lives here |
|---|---|
| TypeScript monorepo | npm workspaces: `apps/api`, `apps/worker`, `apps/web`, `packages/shared` |
| Hono | `apps/api/src/app.ts` |
| PostgreSQL, multi-tenancy | `db/schema.sql` (Row Level Security per tenant) |
| Temporal | `apps/worker/src/workflows.ts`, `activities.ts` |
| Next.js | `apps/web/app/*` |
| Agent harness and tools | `apps/api/src/agent/harness.ts`, `tools.ts` |
| Grounding | `checkGrounding()` in `harness.ts` |
| Evals | `apps/api/evals/run.ts` and `cases.json` |
| Tracing | `trace` array returned with every answer |
| Purpose-of-use audit, break-glass | `audit_log` table, `/t/admin/members/:id` |
| White-labeling | `tenants.brand_color` drives the web app color |
| Dependents, accumulators, cost estimates | `apps/api/src/benefits.ts` (pure math), `agent/tools.ts`, page `/members/[id]` |
| Channel adapters (SMS) | `apps/api/src/channels/sms.ts`, simulator at `/sms` |
| Idempotency | `coverages` primary key + `on conflict do nothing`, workflowId = business key |

---

## 1. Install (one time)

You need **Node 20+**, **Docker Desktop** (open and running), and the **Temporal CLI** (`brew install temporal` on Mac).

```bash
git clone <this repo> && cd rima-mini
cp .env.example .env
npm install
docker compose up -d      # Postgres in the background
npm run db:reset          # create tables, the app_user role, and seed data
```

## 2. Run it (4 terminals, leave them all running)

| Terminal | Command |
|---|---|
| 1 | `temporal server start-dev` (Temporal UI: http://localhost:8233) |
| 2 | `npm run dev:api` (API: http://localhost:8787) |
| 3 | `npm run dev:worker` |
| 4 | `npm run dev:web` (app: http://localhost:3000) |

Use a 5th terminal for commands like `npm test`, `npm run evals`, and curl.

**After `git pull`:** run `npm install`, then restart terminals 2, 3 and 4 (Ctrl+C once, run the command again).
Run `npm run db:reset` only when `db/` changed (it wipes all data).

## 3. Hands-on exercises (do these in order)

### Day 1: Postgres and multi-tenancy (RLS)
1. Read `db/schema.sql`. Find `force row level security` and the `tenant_isolation` policy.
2. In `psql postgres://rima:rima@localhost:5432/rima`:
   ```sql
   select * from plans;                                        -- 0 rows. No tenant set.
   select set_config('app.tenant_id', 'acme-health', false);
   select id from plans;                                       -- only Acme plans
   insert into plans values ('x','blue-river','x','{}');       -- ERROR: RLS blocks writing to another tenant
   ```
3. Read `withTenant()` in `packages/shared/src/index.ts`. Why is `set_config(..., true)` (transaction-local) important with a connection pool?
   *Answer: the pool reuses connections. A session setting would leak tenant A into the next request for tenant B.*

### Day 2: Temporal (spend the most time here)
1. Enroll someone at http://localhost:3000. Open the Temporal UI link on the status page.
2. **Retries:** `sendWelcomeMessage` fails 50% of the time on purpose. In the UI, open the activity and see the attempt count and backoff.
3. **Durability:** while it says `awaiting_documents`, stop the worker (Ctrl+C). Wait. Start it again. The workflow continues from the same place. Nothing was lost.
4. **Signal:** click "HR: mark documents verified". That sends the `documentsVerified` signal. Status goes to `active`.
5. **Timer:** set `DOCS_TIMEOUT=1 minute` in `.env`, restart the API, enroll, and do nothing. It goes to `expired`.
6. **Idempotency:** read `createCoverage`. Run `apps/worker/test/activities.test.ts`: it calls the activity 3 times and gets 1 row.
7. **Determinism:** add `Math.random()` inside the workflow function and see the worker refuse it. Remove it.
8. **Time skipping:** `apps/worker/test/workflow.test.ts` tests a 7 day wait in milliseconds.

### Day 3: Hono API
1. Read `apps/api/src/app.ts`. Notice the tenant middleware, Zod validation, and `app.onError`.
2. Try `curl localhost:8787/t/plans` with no header (400), then with `-H 'x-tenant-id: blue-river'`.
3. Stop Temporal and enroll: you get a clean 503 and the enrollment is marked, not stuck. Read the comment about the **transactional outbox** pattern.
4. Break-glass:
   ```bash
   curl localhost:8787/t/admin/members/<memberId> -H 'x-tenant-id: acme-health'            # 403
   curl localhost:8787/t/admin/members/<memberId> -H 'x-tenant-id: acme-health' \
     -H 'x-admin: aashish' -H 'x-break-glass-reason: Member called, identity verified'      # 200 + red row in audit log
   ```

### Day 4: Agent harness, grounding, evals
1. Enroll a member, verify documents, click "Ask the agent as this member".
2. Ask the fever question at hour 23, then at hour 14. Compare: Boulder Kids Urgent Care only appears in the daytime.
3. Ask `my son is not breathing`. The **guardrail** answers before any tool runs (see the trace).
4. **Break grounding on purpose:** in `composeAnswer()`, change `copay $${copay}` to `copay $${copay + 5}`. Ask again: `Grounded: NO` and the member gets the safe fallback instead of a wrong number. Run `npm run evals` and watch it fail. Undo it.
5. **Swap the brain:** put an `ANTHROPIC_API_KEY` in `.env` and run `npm run evals` again. Same tools, same grounding check, same evals, now with Claude choosing the tools.
6. Add one new eval case to `cases.json` (for example, a Blue River member). Make it pass.

### Family, deductible and cost (built: Rima's fever scenario)
1. Enroll someone on **Acme HDHP Saver** and finish it. Open **Enrollments**, then **Family**.
2. Add a child (born 2020). Add a claim of $1500 for the parent and $400 for the child.
3. Click the child: see what they would pay for each kind of care, and why.
4. Ask the agent "My son has a fever" at hour 21. Same numbers as the page, because both call `benefits.ts`.
5. Add a second child and ask "my kid is sick": the agent asks which child instead of guessing.
6. Add a child born 1998: the agent says they are no longer covered (dependents are covered until 26).
7. Add claims until the family deductible is met: costs drop to just the copay.

### SMS channel (built)
1. Enroll a member and fill in **Mobile phone**, e.g. `+13035551234`. Finish the enrollment (HR button).
2. Open **Text the agent**. Send from that same number. The reply comes from the same agent as the web page.
3. Change **From** to a number nobody has: "could not find your account". Switch company to Blue River and text again: the Acme member is not found there.
4. Read `channels/sms.ts`: it only maps the message in and the answer out. The agent did not change.

### Day 5: Next.js and an extension
1. Switch tenant in the top right. The brand color changes (white-labeling from the database).
2. **Extension idea: add a Slack channel adapter** next to `channels/sms.ts`. Same three steps: map the message in, call `askAgent()`, format the answer out.

---

## 4. What I would say in the interview

- "I built a small version of your platform on your stack: Hono, Postgres with row level security for tenants, Temporal for enrollment, Next.js, and an agent harness with tools, a grounding check, traces, and evals."
- "The agent never invents a number. Every copay and phone number in the answer must appear in a tool result, or the member gets a safe fallback."
- "Emergencies skip the model entirely. A guardrail answers before any tool or LLM call."
- "Enrollment is a Temporal workflow because it waits days for documents and calls flaky providers. Activities are idempotent, so retries are safe."
- "Every tool call writes a purpose-of-use audit row, and break-glass access needs a reason and is flagged."
- "Evals run the same questions on every change, so I can swap prompts or models and see if quality drops."

## 5. Bugs found while testing (good interview stories)

1. **RLS bypass by superuser.** Docker makes `POSTGRES_USER` a superuser, and superusers skip RLS even with `FORCE`.
   Blue River could read Acme's audit log through the API. Fix: the app connects as `app_user` (no superuser, no bypassrls).
   A test now fails if the app's database role can bypass RLS.
2. **Front-end tenant race.** Pages briefly fetched as the default tenant before reading the saved one, which looked like a leak
   and caused a stale "Not found". Fix: read the tenant before the first request, clear old errors on success.
3. **Grounding check matched digits as text.** A fake `$5` copay passed because `5` appears in phone numbers.
   Fix: each $ amount must equal a number value returned by a tool, not just appear somewhere in the text. Test added.

## 6. Known shortcuts (not production)

- Tenant comes from a header. Production: from the SSO token (SAML/OIDC).
- Status page polls. Production: server-sent events or websockets.
- No transactional outbox yet (see the comment in `app.ts`).
- Traces are returned in the response. Production: OpenTelemetry or Sentry spans.
- Encryption at rest and envelope encryption for sensitive fields are not implemented.
