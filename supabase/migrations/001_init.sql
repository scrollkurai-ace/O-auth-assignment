-- OAuth App Readiness Agent — Initial Supabase Schema & RLS Policies
-- Paste into the Supabase SQL Editor or apply via Supabase CLI.

create extension if not exists pgcrypto;

-- 1. Persisted OAuth Readiness Guides
create table if not exists public.guides (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  domain text,
  use_case text not null,
  guide_json jsonb not null,
  label text not null default 'agent_generated'
    check (label in ('human_reviewed', 'agent_generated')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_guides_domain on public.guides (domain);
create index if not exists idx_guides_updated_at on public.guides (updated_at desc);

-- 2. Generation Jobs & SSE Event Logs
create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  input text not null,
  use_case text not null,
  status text not null default 'running'
    check (status in ('running', 'needs_disambiguation', 'completed', 'partial', 'failed')),
  stage text not null default 'resolve',
  events_json jsonb not null default '[]'::jsonb,
  partial_json jsonb,
  guide_slug text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_jobs_status on public.jobs (status);
create index if not exists idx_jobs_guide_slug on public.jobs (guide_slug);
create index if not exists idx_jobs_created_at on public.jobs (created_at desc);

-- 3. Daily Live Run Usage Limits (server-only access)
create table if not exists public.usage_limits (
  date_key text primary key,
  live_runs_count integer not null default 0 check (live_runs_count >= 0)
);

-- Keep updated_at current on row updates
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_guides_updated_at on public.guides;
create trigger trg_guides_updated_at
  before update on public.guides
  for each row execute function public.set_updated_at();

drop trigger if exists trg_jobs_updated_at on public.jobs;
create trigger trg_jobs_updated_at
  before update on public.jobs
  for each row execute function public.set_updated_at();

-- Enable Row Level Security (RLS) on all tables
alter table public.guides enable row level security;
alter table public.jobs enable row level security;
alter table public.usage_limits enable row level security;

-- Public read access (non-sensitive public read) on guides and jobs only
drop policy if exists "guides_public_select" on public.guides;
create policy "guides_public_select"
  on public.guides
  for select
  to anon, authenticated
  using (true);

drop policy if exists "jobs_public_select" on public.jobs;
create policy "jobs_public_select"
  on public.jobs
  for select
  to anon, authenticated
  using (true);

-- Service-role only full access (all INSERT / UPDATE / DELETE restricted to service_role)
drop policy if exists "guides_service_role_all" on public.guides;
create policy "guides_service_role_all"
  on public.guides
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "jobs_service_role_all" on public.jobs;
create policy "jobs_service_role_all"
  on public.jobs
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "usage_limits_service_role_all" on public.usage_limits;
create policy "usage_limits_service_role_all"
  on public.usage_limits
  for all
  to service_role
  using (true)
  with check (true);

-- Explicit privilege grants & hardening (required on newer Supabase Postgres projects alongside RLS)
grant usage on schema public to anon, authenticated, service_role;

grant select on public.guides to anon, authenticated;
grant select on public.jobs to anon, authenticated;
revoke insert, update, delete on public.guides from anon, authenticated;
revoke insert, update, delete on public.jobs from anon, authenticated;
revoke all on public.usage_limits from anon, authenticated;

grant all privileges on table public.guides, public.jobs, public.usage_limits to service_role;
