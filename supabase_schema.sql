-- ShiftLeft AIOps — External Supabase PostgreSQL Schema
-- Paste and run this once in your Supabase Dashboard -> SQL Editor.

create table if not exists public.services (
  id text primary key,
  name text not null,
  domain text not null default 'Commerce',
  endpoint_url text not null,
  status text not null default 'healthy' check (status in ('healthy', 'degraded', 'down')),
  latency_ms integer not null default 18,
  error_rate numeric not null default 0,
  downtime_cost_per_min integer not null default 9000,
  sla_minutes integer not null default 5,
  active_fault_code text,
  active_fault_summary text,
  last_checked_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.sops (
  id text primary key,
  sop_code text not null,
  title text not null,
  category text not null,
  page_number integer not null default 1,
  section_ref text not null,
  risk_policy text not null check (risk_policy in ('SAFE', 'RISKY')),
  recommended_action_id text not null,
  symptoms text not null,
  approved_steps jsonb not null default '[]'::jsonb,
  blast_radius text not null,
  rollback_plan text not null,
  source_filename text,
  created_at timestamptz not null default now()
);

create table if not exists public.tickets (
  id text primary key,
  ticket_number text not null,
  service_id text not null references public.services(id) on delete cascade,
  service_name text not null,
  status text not null check (status in ('OPEN', 'ANALYZING', 'SOP_RETRIEVED', 'PENDING_APPROVAL', 'REMEDIATING', 'RESOLVED', 'ESCALATED')),
  severity text not null default 'P2_HIGH',
  error_signature text not null,
  duplicate_count integer not null default 1,
  raw_logs text not null,
  sla_minutes integer not null default 5,
  sla_deadline_at timestamptz not null,
  resolution_seconds numeric,
  resolution_mode text check (resolution_mode in ('AUTO_HEALED', 'HITL_APPROVED', 'MANUAL_ESCALATED')),
  downtime_cost_per_min integer not null default 9000,
  agent1_diagnosis jsonb,
  agent2_sop_match jsonb,
  agent3_remediation jsonb,
  health_probe jsonb,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table if not exists public.audit_logs (
  id bigserial primary key,
  ticket_id text references public.tickets(id) on delete set null,
  actor text not null,
  action_type text not null,
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.api_usage_logs (
  id bigserial primary key,
  model text not null,
  agent_name text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  total_tokens integer not null default 0,
  key_slot text not null default 'primary',
  status_code integer not null default 200,
  latency_ms integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists idx_tickets_status on public.tickets(status);
create index if not exists idx_tickets_created_at on public.tickets(created_at desc);
create index if not exists idx_audit_logs_created_at on public.audit_logs(created_at desc);
create index if not exists idx_api_usage_created_at on public.api_usage_logs(created_at desc);

-- Real PostgreSQL database size RPC (used for accurate 500 MB free-tier tracking)
create or replace function public.get_db_size_bytes()
returns bigint
language sql
security definer
as $$
  select pg_database_size(current_database())::bigint;
$$;
