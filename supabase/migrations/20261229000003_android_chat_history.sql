-- Backend persistence for Openmi Android Personal Chat Mode conversation history.
-- Stores per-user chat conversations and their message arrays with strict owner-only RLS.

create table if not exists public.user_chat_conversations (
    user_id uuid not null references auth.users(id) on delete cascade,
    id text not null check (char_length(trim(id)) between 1 and 128),
    mode text not null default 'chat' check (mode in ('chat', 'code')),
    title text not null default 'New Chat' check (char_length(title) <= 200),
    messages jsonb not null default '[]'::jsonb,
    updated_at_ms bigint not null default (extract(epoch from now()) * 1000)::bigint,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (user_id, id)
);

create index if not exists idx_user_chat_conversations_user_mode_updated
    on public.user_chat_conversations (user_id, mode, updated_at_ms desc);

alter table public.user_chat_conversations enable row level security;

revoke all on public.user_chat_conversations from public, anon, authenticated;
grant select, insert, update, delete on public.user_chat_conversations to authenticated;
grant select, insert, update, delete on public.user_chat_conversations to service_role;

drop policy if exists "user_chat_conversations_owner_all" on public.user_chat_conversations;
create policy "user_chat_conversations_owner_all"
    on public.user_chat_conversations
    for all
    to authenticated
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);
