# Benefits Navigation Agent Platform

![CI](https://github.com/ashishspkota14/rima-mini/actions/workflows/ci.yml/badge.svg)

A reference implementation of an agentic health-benefits navigation platform. Members ask questions over
web or SMS and get answers grounded in **their own plan, their family's coverage, and their deductible
progress**, with tenant isolation, audit trails, and durable workflows designed in from the start.

**Stack:** TypeScript · Hono · PostgreSQL · Temporal · Next.js · Vitest · GitHub Actions

---

## The problem it solves

> A parent texts at 9 PM. Their son has a fever and the pediatrician is closed.
> Where should they go tonight, and what will it cost?

```
Leo is covered as a dependent on Acme HDHP Saver. Your family has met $1900 of the $6000
family deductible, and Leo has met $400 of $3000.
Here are your in-network options on Acme HDHP Saver that are open right now:
1. Nurse line: Acme 24/7 Nurse Line, 1-800-555-0100, open 24 hours, copay $0
2. Video visit: CareNow Telehealth, 1-800-555-0101, open 24 hours, you pay about $79
   (deductible not met yet; copay $45 after deductible)
3. Emergency room: Childrens Hospital ER, 303-555-0104, open 24 hours, you pay about $2200 ...
```

To produce that answer the agent identifies which family member is sick, confirms dependent coverage,
derives deductible progress from claims, filters to in-network providers open at the member's local time,
estimates cost per option, and verifies every number against tool output before replying.

---

## Architecture

```mermaid
flowchart LR
  subgraph Channels
    WEB[Next.js web app]
    SMS[SMS webhook<br/>Twilio-style]
  end
  subgraph API[Hono API]
    MW[Tenant middleware]
    AG[Agent harness<br/>guardrails · tracing · grounding]
    TOOLS[Agent tools<br/>tenant-scoped · audited]
    BEN[Benefits engine<br/>pure functions]
  end
  subgraph Temporal
    WF[Enrollment workflow]
    WK[Worker<br/>idempotent activities]
  end
  DB[(PostgreSQL<br/>row level security)]

  WEB --> MW
  SMS --> AG
  MW --> AG --> TOOLS --> DB
  TOOLS --> BEN
  WEB -->|family & costs page| BEN
  MW -->|start / signal / query| WF
  WF --> WK --> DB
```

## Key design decisions

| Area | Decision | Why |
|---|---|---|
| Multi-tenancy | Postgres row level security on every tenant table; tenant set per transaction with `set_config(..., true)` | Isolation enforced by the database, not by remembering a `WHERE` clause. Transaction-local setting cannot leak across pooled connections. |
| Least privilege | App connects as `app_user` (no superuser, no `BYPASSRLS`); a test fails if that ever changes | Superusers bypass RLS even with `FORCE`. |
| Enrollment | Temporal workflow with retries, a signal (documents verified), a query, and a durable timeout | Enrollment waits days on external events and calls unreliable providers. State survives worker restarts and deploys. |
| Idempotency | Coverage keyed by enrollment id with `ON CONFLICT DO NOTHING`; workflow id is the business key | Retries and double submits cannot create duplicates. |
| Agent harness | Tools, tracing, grounding, and guardrails are independent of the model; rule-based planner by default, Claude when `ANTHROPIC_API_KEY` is set | The model can be swapped without changing safety properties or evals. |
| Grounding | Every `$` amount must equal a value returned by a tool; phone numbers must appear in tool output. Otherwise the member gets a safe fallback | The agent never shows a number it cannot back up. |
| Guardrails | Emergency language is answered before any tool or model call | Emergencies never wait on an LLM. |
| Benefits engine | Deductible and cost math lives in one module of pure functions used by both the app and the agent | The app screen and the agent cannot disagree. |
| Accumulators | Deductible progress is derived from claims, never stored separately; embedded family deductible | No second number that can drift out of sync. |
| Channels | SMS is a thin adapter: map message in, call the same agent, format out (TwiML). Tenant comes from the number texted | New channels (Slack, Teams, MCP) do not touch the agent. |
| Audit | Every read or write of member data records actor, member, purpose of use, and action; break-glass access requires a reason | Required for regulated health data. |

## Repository layout

| Path | Contents |
|---|---|
| `apps/api` | Hono API, agent harness and tools, benefits engine, SMS adapter, tests, evals |
| `apps/worker` | Temporal workflow, activities, worker, workflow and activity tests |
| `apps/web` | Next.js app: enrollment, family and costs, agent chat, SMS simulator, audit log |
| `packages/shared` | Database access with tenant scoping, audit helper, shared types |
| `db` | Schema (RLS policies, roles) and seed data for two tenants |
| `docs` | [Engineering notes](docs/engineering-notes.md) and [demo walkthrough](docs/walkthrough.md) |
| `CLAUDE.md`, `.claude/skills` | Rules and skills for coding agents working in this repo |

## Testing and quality

| Layer | What it covers |
|---|---|
| Unit | Deductible and cost math, dependent eligibility, grounding check, SMS formatting |
| Integration | Agent answers against a real database, tenant isolation, audit rows, break-glass, SMS adapter |
| Workflow | Enrollment workflow on Temporal's time-skipping test server (a 7-day wait runs in milliseconds) |
| Activities | Idempotent coverage creation and eligibility rules against Postgres |
| Evals | 11 end-to-end agent scenarios with required and forbidden content, grounding, and p95 latency |
| Safety regression | Fails if the app's database role can bypass row level security |
| CI | GitHub Actions runs type checks, all tests, evals, and the web build on every push |

```bash
npm test          # unit, integration, workflow, activity tests
npm run evals     # agent evals: pass rate and p95 latency
npm run typecheck
```

## Running locally

Requires Node 20+, Docker, and the Temporal CLI (`brew install temporal`).

```bash
cp .env.example .env
npm install
docker compose up -d      # PostgreSQL
npm run db:reset          # schema, app_user role, seed data
```

Run each in its own terminal:

| Process | Command | URL |
|---|---|---|
| Temporal dev server | `temporal server start-dev` | http://localhost:8233 |
| API | `npm run dev:api` | http://localhost:8787 |
| Worker | `npm run dev:worker` | |
| Web | `npm run dev:web` | http://localhost:3000 |

See the [demo walkthrough](docs/walkthrough.md) for a guided tour of each feature.

## Limitations and next steps

- Tenant is taken from a header in development; production would derive it from the SSO session (OIDC/SAML).
- Workflow start is not yet transactional with the database write (transactional outbox pattern planned).
- Sensitive fields are not yet envelope-encrypted; planned with per-tenant data keys and key rotation.
- Traces are returned in the API response; production would export OpenTelemetry spans to an observability backend.
- Provider hours come from a single field; contradictions between provider data and plan notes are not yet reconciled.
- Claims are entered manually; production would ingest payer feeds (EDI 837/835).
