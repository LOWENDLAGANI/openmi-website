-- Cloud URL sync for Openmi Desktop Remote Control (Cloudflare Quick Tunnel auto-reconnect).
-- Stores each user's Desktop device ID, display name, and latest Cloudflare Tunnel URL
-- with strict owner-only RLS. No pairing secrets or session tokens are ever stored here;
-- authentication remains end-to-end between Openmi Android and Openmi Desktop over HTTPS.

create table if not exists public.user_remote_devices (
    user_id uuid not null references auth.users(id) on delete cascade,
    device_id text not null check (char_length(device_id) between 1 and 128),
    device_name text not null default '' check (char_length(device_name) <= 80),
    tunnel_url text not null default '' check (char_length(tunnel_url) <= 300),
    urls jsonb not null default '[]'::jsonb,
    app_version text not null default '' check (char_length(app_version) <= 40),
    online boolean not null default true,
    updated_at_ms bigint not null default (extract(epoch from now()) * 1000)::bigint,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (user_id, device_id)
);

create index if not exists idx_user_remote_devices_user_updated
    on public.user_remote_devices (user_id, updated_at_ms desc);

create or replace function public.touch_user_remote_devices_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at := now();
    return new;
end;
$$;

drop trigger if exists trg_user_remote_devices_updated_at on public.user_remote_devices;
create trigger trg_user_remote_devices_updated_at
    before update on public.user_remote_devices
    for each row
    execute function public.touch_user_remote_devices_updated_at();

alter table public.user_remote_devices enable row level security;

revoke all on public.user_remote_devices from public, anon, authenticated;
grant select, insert, update, delete on public.user_remote_devices to authenticated;
grant select, insert, update, delete on public.user_remote_devices to service_role;

drop policy if exists "user_remote_devices_owner_all" on public.user_remote_devices;
create policy "user_remote_devices_owner_all"
    on public.user_remote_devices
    for all
    to authenticated
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);
