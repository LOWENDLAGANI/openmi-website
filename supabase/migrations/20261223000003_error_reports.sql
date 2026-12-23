create table if not exists public.error_reports (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('website', 'cli', 'android')),
  message text not null,
  path text not null default '',
  context text not null default '',
  app_version text not null default '',
  status text not null default 'new' check (status in ('new', 'reviewed')),
  notification_sent boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_error_reports_created_at
  on public.error_reports (created_at desc);
create index if not exists idx_error_reports_status_created_at
  on public.error_reports (status, created_at desc);

alter table public.error_reports enable row level security;
revoke all on table public.error_reports from public, anon, authenticated;
grant select, insert, update on table public.error_reports to service_role;
