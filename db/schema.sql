set client_min_messages = warning;
-- Rima Mini schema
-- Teaches: multi-tenancy with Postgres Row Level Security (RLS), idempotent writes,
-- and a purpose-of-use audit log.

drop table if exists claims, audit_log, enrollments, coverages, members, providers, plans, tenants cascade;

-- One row per employer / health plan customer (white-label tenant)
create table tenants (
  id          text primary key,              -- e.g. 'acme-health'
  name        text not null,
  brand_color text not null default '#2563eb', -- white-labeling: each tenant has its own look
  sms_number  text unique,                       -- each tenant texts members from its own number
  timezone    text not null default 'America/Denver'
);

create table plans (
  id         text primary key,               -- e.g. 'acme-ppo'
  tenant_id  text not null references tenants(id),
  name       text not null,
  -- Benefits as JSON so the agent can ground answers on the member's own plan
  benefits   jsonb not null
);

create table providers (
  id         serial primary key,
  tenant_id  text not null references tenants(id),
  name       text not null,
  kind       text not null,          -- 'urgent_care' | 'er' | 'telehealth' | 'pediatrics' | 'nurse_line'
  phone      text not null,
  open_24h   boolean not null default false,
  in_network_plan_ids text[] not null
);

create table members (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   text not null references tenants(id),
  first_name  text not null,
  last_name   text not null,
  dob         date not null,
  phone       text,                            -- E.164, e.g. +13035551234. Used by the SMS channel.
  -- Family: the subscriber is the employee; dependents point to them with subscriber_id
  relationship  text not null default 'subscriber' check (relationship in ('subscriber','spouse','child')),
  subscriber_id uuid references members(id),
  created_at  timestamptz not null default now(),
  unique (tenant_id, phone)
);

create table enrollments (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   text not null references tenants(id),
  member_id   uuid not null references members(id),
  plan_id     text not null references plans(id),
  status      text not null default 'started', -- started | eligible | coverage_created | awaiting_documents | active | rejected | expired
  detail      text,
  updated_at  timestamptz not null default now()
);

-- Idempotency: one coverage per enrollment, no matter how many times the activity retries
create table coverages (
  enrollment_id uuid primary key references enrollments(id),
  tenant_id     text not null references tenants(id),
  member_id     uuid not null references members(id),
  plan_id       text not null references plans(id),
  starts_on     date not null,
  created_at    timestamptz not null default now()
);

-- Claims: what a person used. ACCUMULATORS (deductible met so far) are DERIVED from claims,
-- never stored as a separate number that can drift out of sync.
create table claims (
  id                 bigserial primary key,
  tenant_id          text not null references tenants(id),
  member_id          uuid not null references members(id),
  service            text not null,
  deductible_applied integer not null check (deductible_applied >= 0),  -- dollars counted toward the deductible
  service_date       date not null default current_date,
  created_at         timestamptz not null default now()
);

-- Purpose-of-use audit trail: WHO touched WHOSE data, WHY, and WHEN
create table audit_log (
  id         bigserial primary key,
  tenant_id  text not null,
  actor      text not null,          -- 'agent', 'api', 'worker', 'admin:<name>'
  member_id  uuid,
  purpose    text not null,          -- 'enrollment' | 'member_support' | 'break_glass'
  action     text not null,          -- 'read_plan' | 'create_coverage' | ...
  detail     jsonb,
  at         timestamptz not null default now()
);

-- Row Level Security: every query only sees rows for the tenant set on the connection.
-- The API sets it per request with: select set_config('app.tenant_id', $1, true)
do $$
declare t text;
begin
  foreach t in array array['plans','providers','members','enrollments','coverages','claims','audit_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);  -- applies even to the table owner
    execute format($p$create policy tenant_isolation on %I
      using (tenant_id = current_setting('app.tenant_id', true))
      with check (tenant_id = current_setting('app.tenant_id', true))$p$, t);
  end loop;
end $$;

-- The app must NOT connect as a superuser: superusers skip RLS entirely, even with FORCE.
-- In Docker, POSTGRES_USER (rima) is a superuser, so the app uses this limited role instead.
do $$ begin
  if not exists (select from pg_roles where rolname = 'app_user') then
    create role app_user login password 'app' nosuperuser nobypassrls;
  end if;
end $$;
grant usage on schema public to app_user;
grant select, insert, update, delete on all tables in schema public to app_user;
grant usage, select on all sequences in schema public to app_user;
