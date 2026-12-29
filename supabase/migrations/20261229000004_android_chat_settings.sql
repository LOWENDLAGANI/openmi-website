-- Backend persistence for Openmi Android Personal Chat Mode settings.
-- Stores per-user companion identity (name, vibe, custom instructions, setup state),
-- active chat mode, and chat model selection with strict owner-only RLS.

create table if not exists public.user_chat_settings (
    user_id uuid primary key references auth.users(id) on delete cascade,
    companion_name text not null default '' check (char_length(companion_name) <= 40),
    companion_vibe text not null default 'Chill' check (companion_vibe in ('Chill', 'Witty', 'Warm', 'Direct')),
    companion_custom_instructions text not null default '' check (char_length(companion_custom_instructions) <= 1500),
    has_completed_companion_setup boolean not null default false,
    active_chat_mode text not null default 'code' check (active_chat_mode in ('chat', 'code')),
    selected_chat_model text not null default '' check (char_length(selected_chat_model) <= 200),
    selected_chat_model_key text not null default '' check (char_length(selected_chat_model_key) <= 400),
    extra_settings jsonb not null default '{}'::jsonb,
    updated_at_ms bigint not null default (extract(epoch from now()) * 1000)::bigint,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create or replace function public.touch_user_chat_settings_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at := now();
    return new;
end;
$$;

drop trigger if exists trg_user_chat_settings_updated_at on public.user_chat_settings;
create trigger trg_user_chat_settings_updated_at
    before update on public.user_chat_settings
    for each row
    execute function public.touch_user_chat_settings_updated_at();

alter table public.user_chat_settings enable row level security;

revoke all on public.user_chat_settings from public, anon, authenticated;
grant select, insert, update, delete on public.user_chat_settings to authenticated;
grant select, insert, update, delete on public.user_chat_settings to service_role;

drop policy if exists "user_chat_settings_owner_all" on public.user_chat_settings;
create policy "user_chat_settings_owner_all"
    on public.user_chat_settings
    for all
    to authenticated
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);
