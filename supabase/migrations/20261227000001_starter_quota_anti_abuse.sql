-- Anti-abuse protection for the one-time 2M free starter token quota:
--   1. Permanent hashed claim tombstone table (`public.starter_quota_claims`) that survives
--      account deletion (`ON DELETE SET NULL`), blocking delete-and-re-register farming.
--   2. Canonical email hashing (strips Gmail dots and +aliases across providers) and OAuth
--      identity hashing (`provider:provider_id`), plus device ID and IP/subnet claim caps.
--   3. Removes automatic starter quota grants from `handle_new_auth_user_starter_quota`,
--      `sync_user_daily_credits`, and `check_turn_quota` so all starter grants flow through
--      the gated `claim-starter` Edge Function (verified email + Turnstile + anti-abuse checks).
--   4. Soft-deny policy: flagged/duplicate accounts remain active with 0 starter tokens and
--      can still use BYOK or purchase a pass.

create extension if not exists pgcrypto with schema extensions;

-- ============================================================================
-- 1. Configurable anti-abuse limits on app_settings
-- ============================================================================
alter table public.app_settings
    add column if not exists starter_max_claims_per_device integer not null default 1,
    add column if not exists starter_max_claims_per_ip integer not null default 2,
    add column if not exists starter_max_claims_per_subnet integer not null default 5,
    add column if not exists starter_ip_window_hours integer not null default 168,
    add column if not exists starter_require_turnstile boolean not null default true,
    add column if not exists starter_block_disposable_emails boolean not null default true;

-- ============================================================================
-- 2. Track starter claim state on user_credits for clean client/UI feedback
-- ============================================================================
alter table public.user_credits
    add column if not exists starter_quota_status text not null default 'unclaimed',
    add column if not exists starter_quota_denied_reason text;

do $$
begin
    if not exists (
        select 1
        from pg_constraint
        where conname = 'user_credits_starter_quota_status_check'
          and conrelid = 'public.user_credits'::regclass
    ) then
        alter table public.user_credits
            add constraint user_credits_starter_quota_status_check
            check (starter_quota_status in ('unclaimed', 'granted', 'denied'));
    end if;
end;
$$;

update public.user_credits
set starter_quota_status = 'granted'
where starter_quota_granted = true
  and starter_quota_status = 'unclaimed';

-- ============================================================================
-- 3. Canonical email normalization & SHA-256 helpers
-- ============================================================================
create or replace function public.canonicalize_email(p_email text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
    v_clean text := lower(trim(coalesce(p_email, '')));
    v_at integer;
    v_local text;
    v_domain text;
    v_plus integer;
begin
    v_at := position('@' in v_clean);
    if v_at <= 1 then
        return v_clean;
    end if;

    v_local := substring(v_clean from 1 for v_at - 1);
    v_domain := substring(v_clean from v_at + 1);

    if v_domain = 'googlemail.com' then
        v_domain := 'gmail.com';
    end if;

    v_plus := position('+' in v_local);
    if v_plus > 1 then
        v_local := substring(v_local from 1 for v_plus - 1);
    end if;

    if v_domain = 'gmail.com' then
        v_local := replace(v_local, '.', '');
    end if;

    return v_local || '@' || v_domain;
end;
$$;

create or replace function public.sha256_hex(p_input text)
returns text
language sql
immutable
set search_path = public, extensions
as $$
    select encode(digest(convert_to(coalesce(p_input, ''), 'UTF8'), 'sha256'), 'hex');
$$;

revoke all on function public.canonicalize_email(text) from public, anon, authenticated;
grant execute on function public.canonicalize_email(text) to service_role;

revoke all on function public.sha256_hex(text) from public, anon, authenticated;
grant execute on function public.sha256_hex(text) to service_role;

-- ============================================================================
-- 4. Permanent hashed claim tombstone & audit table
-- ============================================================================
create table if not exists public.starter_quota_claims (
    id bigserial primary key,
    user_id uuid references auth.users(id) on delete set null,
    email_hash text not null,
    oauth_identity_hash text,
    device_id_hash text,
    ip_hash text,
    ip_subnet_hash text,
    platform text not null default 'web',
    granted_units bigint not null default 0,
    status text not null default 'granted' check (status in ('granted', 'denied')),
    denial_reason text,
    created_at timestamptz not null default now()
);

create unique index if not exists starter_quota_claims_granted_email_uidx
    on public.starter_quota_claims (email_hash)
    where status = 'granted';

create unique index if not exists starter_quota_claims_granted_oauth_uidx
    on public.starter_quota_claims (oauth_identity_hash)
    where status = 'granted' and oauth_identity_hash is not null;

create index if not exists starter_quota_claims_granted_device_idx
    on public.starter_quota_claims (device_id_hash, created_at desc)
    where status = 'granted' and device_id_hash is not null;

create index if not exists starter_quota_claims_granted_ip_idx
    on public.starter_quota_claims (ip_hash, created_at desc)
    where status = 'granted' and ip_hash is not null;

create index if not exists starter_quota_claims_granted_subnet_idx
    on public.starter_quota_claims (ip_subnet_hash, created_at desc)
    where status = 'granted' and ip_subnet_hash is not null;

create index if not exists starter_quota_claims_user_idx
    on public.starter_quota_claims (user_id)
    where user_id is not null;

create index if not exists starter_quota_claims_created_idx
    on public.starter_quota_claims (created_at desc);

alter table public.starter_quota_claims enable row level security;
revoke all on table public.starter_quota_claims from public, anon, authenticated;
grant all on table public.starter_quota_claims to service_role;
grant usage, select on sequence public.starter_quota_claims_id_seq to service_role;

-- Backfill tombstones for all existing users who already received the starter quota
-- so they cannot delete and re-register to claim it again.
insert into public.starter_quota_claims (
    user_id,
    email_hash,
    oauth_identity_hash,
    platform,
    granted_units,
    status,
    denial_reason,
    created_at
)
select
    u.id,
    public.sha256_hex(public.canonicalize_email(u.email)),
    (
        select public.sha256_hex(lower(i.provider) || ':' || i.provider_id)
        from auth.identities i
        where i.user_id = u.id
          and lower(i.provider) <> 'email'
          and nullif(trim(i.provider_id), '') is not null
        order by i.created_at asc
        limit 1
    ),
    coalesce(nullif(trim(u.raw_user_meta_data ->> 'signup_platform'), ''), 'web'),
    coalesce((select free_starter_quota from public.app_settings where id = 1), 2000000),
    'granted',
    null,
    coalesce(u.created_at, now())
from auth.users u
join public.user_credits c on c.user_id = u.id
where c.starter_quota_granted = true
  and nullif(trim(u.email), '') is not null
on conflict do nothing;

-- ============================================================================
-- 5. Auth signup trigger: initialize user_credits row with 0 starter quota
--    (starter tokens are now claimed through the gated claim-starter endpoint)
-- ============================================================================
create or replace function public.handle_new_auth_user_starter_quota()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_today date := (v_now at time zone 'utc')::date;
    v_free_daily integer := 6;
begin
    select coalesce(free_daily_credits, 6)
    into v_free_daily
    from public.app_settings
    where id = 1;

    insert into public.user_credits (
        user_id,
        plan,
        balance,
        wallet_credit,
        daily_tokens_used,
        daily_quota_used,
        quota_wallet,
        starter_quota_granted,
        starter_quota_status,
        starter_quota_denied_reason,
        last_reset_date,
        updated_at
    )
    values (
        new.id,
        'free',
        v_free_daily,
        0,
        0,
        0,
        0,
        false,
        'unclaimed',
        null,
        v_today,
        v_now
    )
    on conflict (user_id) do nothing;

    return new;
end;
$$;

revoke all on function public.handle_new_auth_user_starter_quota() from public, anon, authenticated;

-- ============================================================================
-- 6. sync_user_daily_credits: no automatic starter grant; exposes claim status
-- ============================================================================
create or replace function public.sync_user_daily_credits(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_today date := (v_now at time zone 'utc')::date;
    v_next_reset timestamptz := ((v_today + 1)::timestamp at time zone 'utc');
    v_free_daily integer := 6;
    v_paid_daily integer := 15;
    v_free_starter_quota bigint := 2000000;
    v_pass_15_quota bigint := 25000000;
    v_pass_30_quota bigint := 50000000;
    v_ultra_30_quota bigint := 200000000;
    v_coin_quota_units bigint := 250000;
    v_ultra_30_coin_cost integer := 89;
    v_payment_link text := 'https://sociabuzz.com/minetallestmc/tribe';
    v_topup_paused boolean := false;
    v_row public.user_credits%rowtype;
    v_is_ultra boolean := false;
    v_is_paid boolean := false;
    v_effective_plan text := 'free';
    v_daily_limit integer := 6;
    v_daily_token_limit bigint := 0;
    v_legacy_quota_used bigint := 0;
    v_legacy_quota_limit bigint := 0;
    v_payg_mode boolean := true;
begin
    select
        coalesce(free_daily_credits, 6),
        coalesce(paid_daily_credits, 15),
        coalesce(free_starter_quota, 2000000),
        coalesce(pass_15_quota, 25000000),
        coalesce(pass_30_quota, 50000000),
        coalesce(ultra_30_quota, 200000000),
        coalesce(coin_quota_units, 250000),
        coalesce(ultra_30_coin_cost, 89),
        coalesce(nullif(trim(payment_link), ''), 'https://sociabuzz.com/minetallestmc/tribe'),
        coalesce(topup_paused, false)
    into
        v_free_daily,
        v_paid_daily,
        v_free_starter_quota,
        v_pass_15_quota,
        v_pass_30_quota,
        v_ultra_30_quota,
        v_coin_quota_units,
        v_ultra_30_coin_cost,
        v_payment_link,
        v_topup_paused
    from public.app_settings
    where id = 1;

    insert into public.user_credits (
        user_id, plan, balance, wallet_credit, daily_tokens_used, daily_quota_used,
        quota_wallet, starter_quota_granted, starter_quota_status, last_reset_date, updated_at
    )
    values (p_user_id, 'free', v_free_daily, 0, 0, 0, 0, false, 'unclaimed', v_today, v_now)
    on conflict (user_id) do nothing;

    select * into v_row
    from public.user_credits
    where user_id = p_user_id
    for update;

    v_is_ultra := (v_row.ultra_until is not null and v_row.ultra_until > v_now);
    v_is_paid := v_is_ultra or (v_row.paid_until is not null and v_row.paid_until > v_now);
    v_effective_plan := case when v_is_ultra then 'ultra' when v_is_paid then 'paid' else 'free' end;
    v_daily_limit := case when v_is_ultra then v_paid_daily * 10 when v_is_paid then v_paid_daily else v_free_daily end;
    v_daily_token_limit := case when v_is_ultra then v_ultra_30_quota when v_is_paid then v_pass_30_quota else 0 end;

    -- Keep raw daily telemetry counters tidy on UTC day rollover (no free quota reset).
    if v_row.last_reset_date < v_today then
        v_row.balance := v_daily_limit;
        v_row.daily_tokens_used := 0;
        v_row.daily_quota_used := 0;
        v_row.last_reset_date := v_today;
    end if;

    -- Expire unused pass bundle units when the pass window has ended.
    if not v_is_paid and (v_row.pass_quota_remaining > 0 or v_row.pass_quota_total > 0) then
        v_row.pass_quota_remaining := 0;
        v_row.pass_quota_total := 0;
    end if;

    if v_row.pass_expires_at is not null and v_row.pass_expires_at <= v_now then
        v_row.active_model := null;
        v_row.pass_started_at := null;
        v_row.pass_expires_at := null;
        v_row.pass_daily_spent := 0;
        v_row.pass_wallet_spent := 0;
        v_row.pass_session_id := null;
    end if;

    update public.user_credits
    set plan = v_effective_plan,
        balance = v_row.balance,
        daily_tokens_used = v_row.daily_tokens_used,
        daily_quota_used = v_row.daily_quota_used,
        pass_quota_remaining = v_row.pass_quota_remaining,
        pass_quota_total = v_row.pass_quota_total,
        last_reset_date = v_row.last_reset_date,
        active_model = v_row.active_model,
        pass_started_at = v_row.pass_started_at,
        pass_expires_at = v_row.pass_expires_at,
        pass_daily_spent = v_row.pass_daily_spent,
        pass_wallet_spent = v_row.pass_wallet_spent,
        pass_session_id = v_row.pass_session_id,
        updated_at = v_now
    where user_id = p_user_id;

    -- Populate legacy daily_quota_* fields for backwards compatibility with older CLI binaries.
    if v_is_paid then
        v_legacy_quota_limit := greatest(v_row.pass_quota_total, v_row.pass_quota_remaining);
        v_legacy_quota_used := greatest(0, v_legacy_quota_limit - v_row.pass_quota_remaining);
        v_payg_mode := (v_row.pass_quota_remaining <= 0);
    else
        v_legacy_quota_limit := 0;
        v_legacy_quota_used := 0;
        v_payg_mode := true;
    end if;

    return jsonb_build_object(
        'plan', v_effective_plan,
        'is_ultra', v_is_ultra,
        'is_paid', v_is_paid,
        'has_paid', v_row.has_paid,
        'ultra_until', v_row.ultra_until,
        'paid_until', v_row.paid_until,
        'balance', v_row.balance,
        'wallet_credit', v_row.wallet_credit,
        'daily_limit', v_daily_limit,
        'daily_tokens_used', v_row.daily_tokens_used,
        'daily_token_limit', v_daily_token_limit,
        'total_tokens_used', v_row.total_tokens_used,
        'daily_quota_used', v_legacy_quota_used,
        'daily_quota_limit', v_legacy_quota_limit,
        'free_daily_quota_used', 0,
        'free_daily_quota_limit', 0,
        'free_starter_quota', v_free_starter_quota,
        'starter_quota_granted', v_row.starter_quota_granted,
        'starter_quota_status', v_row.starter_quota_status,
        'starter_quota_denied_reason', v_row.starter_quota_denied_reason,
        'pass_quota_remaining', v_row.pass_quota_remaining,
        'pass_quota_total', v_row.pass_quota_total,
        'quota_wallet', v_row.quota_wallet,
        'debt_units', v_row.debt_units,
        'payg_mode', v_payg_mode,
        'coin_quota_units', v_coin_quota_units,
        'pass_15_quota', v_pass_15_quota,
        'pass_30_quota', v_pass_30_quota,
        'ultra_30_quota', v_ultra_30_quota,
        'ultra_30_coin_cost', v_ultra_30_coin_cost,
        'next_reset_at', v_next_reset,
        'payment_link', v_payment_link,
        'topup_paused', v_topup_paused
    );
end;
$$;

revoke all on function public.sync_user_daily_credits(uuid) from public, anon, authenticated;
grant execute on function public.sync_user_daily_credits(uuid) to service_role;

-- ============================================================================
-- 7. check_turn_quota: no automatic starter grant
-- ============================================================================
create or replace function public.check_turn_quota(
    p_user_id uuid,
    p_paid_only boolean default false,
    p_allow_wallet boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_today date := (v_now at time zone 'utc')::date;
    v_next_reset timestamptz := ((v_today + 1)::timestamp at time zone 'utc');
    v_free_daily integer := 6;
    v_paid_daily integer := 15;
    v_free_starter_quota bigint := 2000000;
    v_coin_quota_units bigint := 250000;
    v_payment_link text := 'https://sociabuzz.com/minetallestmc/tribe';
    v_row public.user_credits%rowtype;
    v_is_ultra boolean;
    v_is_paid boolean;
    v_plan text;
    v_daily_limit integer;
    v_daily_token_limit bigint;
    v_legacy_quota_used bigint;
    v_legacy_quota_limit bigint;
    v_payg_mode boolean := true;
    v_dirty boolean := false;
begin
    select
        coalesce(free_daily_credits, 6),
        coalesce(paid_daily_credits, 15),
        coalesce(free_starter_quota, 2000000),
        coalesce(coin_quota_units, 250000),
        coalesce(nullif(trim(payment_link), ''), 'https://sociabuzz.com/minetallestmc/tribe')
    into
        v_free_daily,
        v_paid_daily,
        v_free_starter_quota,
        v_coin_quota_units,
        v_payment_link
    from public.app_settings
    where id = 1;

    insert into public.user_credits (
        user_id, plan, balance, wallet_credit, daily_tokens_used, daily_quota_used,
        quota_wallet, starter_quota_granted, starter_quota_status, last_reset_date, updated_at
    )
    values (p_user_id, 'free', v_free_daily, 0, 0, 0, 0, false, 'unclaimed', v_today, v_now)
    on conflict (user_id) do nothing;

    select * into v_row
    from public.user_credits
    where user_id = p_user_id
    for update;

    v_is_ultra := (v_row.ultra_until is not null and v_row.ultra_until > v_now);
    v_is_paid := v_is_ultra or (v_row.paid_until is not null and v_row.paid_until > v_now);
    v_plan := case when v_is_ultra then 'ultra' when v_is_paid then 'paid' else 'free' end;
    v_daily_limit := case when v_is_ultra then v_paid_daily * 10 when v_is_paid then v_paid_daily else v_free_daily end;
    v_daily_token_limit := case when v_is_ultra then 200000000 when v_is_paid then 50000000 else 0 end;

    if v_row.last_reset_date < v_today then
        v_row.balance := v_daily_limit;
        v_row.daily_tokens_used := 0;
        v_row.daily_quota_used := 0;
        v_row.last_reset_date := v_today;
        v_dirty := true;
    end if;

    if not v_is_paid and (v_row.pass_quota_remaining > 0 or v_row.pass_quota_total > 0) then
        v_row.pass_quota_remaining := 0;
        v_row.pass_quota_total := 0;
        v_dirty := true;
    end if;

    if v_dirty then
        update public.user_credits
        set plan = v_plan,
            balance = v_row.balance,
            daily_tokens_used = v_row.daily_tokens_used,
            daily_quota_used = v_row.daily_quota_used,
            pass_quota_remaining = v_row.pass_quota_remaining,
            pass_quota_total = v_row.pass_quota_total,
            last_reset_date = v_row.last_reset_date,
            updated_at = v_now
        where user_id = p_user_id;
    end if;

    if v_is_paid then
        v_legacy_quota_limit := greatest(v_row.pass_quota_total, v_row.pass_quota_remaining);
        v_legacy_quota_used := greatest(0, v_legacy_quota_limit - v_row.pass_quota_remaining);
    else
        v_legacy_quota_limit := 0;
        v_legacy_quota_used := 0;
    end if;

    -- 1. Block turns while overshoot debt is unpaid.
    if v_row.debt_units > 0 then
        return jsonb_build_object(
            'status', 'debt_owed',
            'plan', v_plan,
            'is_ultra', v_is_ultra,
            'is_paid', v_is_paid,
            'has_paid', v_row.has_paid,
            'balance', v_row.balance,
            'wallet_credit', v_row.wallet_credit,
            'daily_limit', v_daily_limit,
            'daily_tokens_used', v_row.daily_tokens_used,
            'daily_token_limit', v_daily_token_limit,
            'daily_quota_used', v_legacy_quota_used,
            'daily_quota_limit', v_legacy_quota_limit,
            'pass_quota_remaining', v_row.pass_quota_remaining,
            'pass_quota_total', v_row.pass_quota_total,
            'quota_wallet', v_row.quota_wallet,
            'debt_units', v_row.debt_units,
            'coin_quota_units', v_coin_quota_units,
            'starter_quota_granted', v_row.starter_quota_granted,
            'starter_quota_status', v_row.starter_quota_status,
            'payg_mode', true,
            'next_reset_at', v_next_reset,
            'payment_link', v_payment_link
        );
    end if;

    -- 2. Model gating: paid_only models strictly require an active Paid or Ultra pass.
    if coalesce(p_paid_only, false) and not v_is_paid then
        return jsonb_build_object(
            'status', 'plan_required',
            'plan', v_plan,
            'is_ultra', v_is_ultra,
            'is_paid', v_is_paid,
            'has_paid', v_row.has_paid,
            'balance', v_row.balance,
            'wallet_credit', v_row.wallet_credit,
            'daily_limit', v_daily_limit,
            'daily_tokens_used', v_row.daily_tokens_used,
            'daily_token_limit', v_daily_token_limit,
            'daily_quota_used', v_legacy_quota_used,
            'daily_quota_limit', v_legacy_quota_limit,
            'pass_quota_remaining', v_row.pass_quota_remaining,
            'pass_quota_total', v_row.pass_quota_total,
            'quota_wallet', v_row.quota_wallet,
            'debt_units', v_row.debt_units,
            'coin_quota_units', v_coin_quota_units,
            'starter_quota_granted', v_row.starter_quota_granted,
            'starter_quota_status', v_row.starter_quota_status,
            'payg_mode', true,
            'next_reset_at', v_next_reset,
            'payment_link', v_payment_link
        );
    end if;

    -- 3. Quota gating: active pass draws from pass bundle -> wallet; free/PAYG draws from wallet.
    if v_is_paid then
        v_payg_mode := (v_row.pass_quota_remaining <= 0);
        if v_row.pass_quota_remaining <= 0 and v_row.quota_wallet <= 0 then
            return jsonb_build_object(
                'status', 'quota_exhausted',
                'plan', v_plan,
                'is_ultra', v_is_ultra,
                'is_paid', v_is_paid,
                'has_paid', v_row.has_paid,
                'balance', v_row.balance,
                'wallet_credit', v_row.wallet_credit,
                'daily_limit', v_daily_limit,
                'daily_tokens_used', v_row.daily_tokens_used,
                'daily_token_limit', v_daily_token_limit,
                'daily_quota_used', v_legacy_quota_used,
                'daily_quota_limit', v_legacy_quota_limit,
                'pass_quota_remaining', v_row.pass_quota_remaining,
                'pass_quota_total', v_row.pass_quota_total,
                'quota_wallet', v_row.quota_wallet,
                'debt_units', v_row.debt_units,
                'coin_quota_units', v_coin_quota_units,
                'starter_quota_granted', v_row.starter_quota_granted,
                'starter_quota_status', v_row.starter_quota_status,
                'payg_mode', true,
                'next_reset_at', v_next_reset,
                'payment_link', v_payment_link
            );
        end if;
    else
        v_payg_mode := true;
        if v_row.quota_wallet <= 0 then
            return jsonb_build_object(
                'status', 'quota_exhausted',
                'plan', v_plan,
                'is_ultra', v_is_ultra,
                'is_paid', v_is_paid,
                'has_paid', v_row.has_paid,
                'balance', v_row.balance,
                'wallet_credit', v_row.wallet_credit,
                'daily_limit', v_daily_limit,
                'daily_tokens_used', v_row.daily_tokens_used,
                'daily_token_limit', v_daily_token_limit,
                'daily_quota_used', v_legacy_quota_used,
                'daily_quota_limit', v_legacy_quota_limit,
                'pass_quota_remaining', 0,
                'pass_quota_total', 0,
                'quota_wallet', v_row.quota_wallet,
                'debt_units', v_row.debt_units,
                'coin_quota_units', v_coin_quota_units,
                'starter_quota_granted', v_row.starter_quota_granted,
                'starter_quota_status', v_row.starter_quota_status,
                'payg_mode', true,
                'next_reset_at', v_next_reset,
                'payment_link', v_payment_link
            );
        end if;
    end if;

    return jsonb_build_object(
        'status', 'ok',
        'plan', v_plan,
        'is_ultra', v_is_ultra,
        'is_paid', v_is_paid,
        'has_paid', v_row.has_paid,
        'balance', v_row.balance,
        'wallet_credit', v_row.wallet_credit,
        'daily_limit', v_daily_limit,
        'daily_tokens_used', v_row.daily_tokens_used,
        'daily_token_limit', v_daily_token_limit,
        'daily_quota_used', v_legacy_quota_used,
        'daily_quota_limit', v_legacy_quota_limit,
        'pass_quota_remaining', v_row.pass_quota_remaining,
        'pass_quota_total', v_row.pass_quota_total,
        'quota_wallet', v_row.quota_wallet,
        'debt_units', v_row.debt_units,
        'coin_quota_units', v_coin_quota_units,
        'starter_quota_granted', v_row.starter_quota_granted,
        'starter_quota_status', v_row.starter_quota_status,
        'payg_mode', v_payg_mode,
        'next_reset_at', v_next_reset,
        'payment_link', v_payment_link
    );
end;
$$;

revoke all on function public.check_turn_quota(uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.check_turn_quota(uuid, boolean, boolean) to service_role;

-- ============================================================================
-- 8. Atomic gated claim RPC: public.claim_starter_quota
-- ============================================================================
create or replace function public.claim_starter_quota(
    p_user_id uuid,
    p_email_hash text,
    p_oauth_identity_hash text default null,
    p_device_id_hash text default null,
    p_ip_hash text default null,
    p_ip_subnet_hash text default null,
    p_platform text default 'web',
    p_disposable_email boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_today date := (v_now at time zone 'utc')::date;
    v_free_daily integer := 6;
    v_free_starter_quota bigint := 2000000;
    v_max_per_device integer := 1;
    v_max_per_ip integer := 2;
    v_max_per_subnet integer := 5;
    v_ip_window_hours integer := 168;
    v_block_disposable boolean := true;
    v_window_start timestamptz;
    v_row public.user_credits%rowtype;
    v_email_hash text := nullif(trim(p_email_hash), '');
    v_oauth_hash text := nullif(trim(p_oauth_identity_hash), '');
    v_device_hash text := nullif(trim(p_device_id_hash), '');
    v_ip_hash text := nullif(trim(p_ip_hash), '');
    v_subnet_hash text := nullif(trim(p_ip_subnet_hash), '');
    v_platform text := coalesce(nullif(trim(lower(p_platform)), ''), 'web');
    v_count integer := 0;
    v_denial_reason text := null;
begin
    if p_user_id is null or v_email_hash is null then
        return jsonb_build_object(
            'status', 'denied',
            'reason', 'invalid_request',
            'granted_units', 0
        );
    end if;

    -- Serialize concurrent claim attempts for the same email, device, or IP.
    perform pg_advisory_xact_lock(hashtext('starter:email:' || v_email_hash));
    if v_device_hash is not null then
        perform pg_advisory_xact_lock(hashtext('starter:device:' || v_device_hash));
    end if;
    if v_ip_hash is not null then
        perform pg_advisory_xact_lock(hashtext('starter:ip:' || v_ip_hash));
    end if;

    select
        coalesce(free_daily_credits, 6),
        greatest(0, coalesce(free_starter_quota, 2000000)),
        greatest(1, coalesce(starter_max_claims_per_device, 1)),
        greatest(1, coalesce(starter_max_claims_per_ip, 2)),
        greatest(1, coalesce(starter_max_claims_per_subnet, 5)),
        greatest(1, coalesce(starter_ip_window_hours, 168)),
        coalesce(starter_block_disposable_emails, true)
    into
        v_free_daily,
        v_free_starter_quota,
        v_max_per_device,
        v_max_per_ip,
        v_max_per_subnet,
        v_ip_window_hours,
        v_block_disposable
    from public.app_settings
    where id = 1;

    v_window_start := v_now - make_interval(hours => v_ip_window_hours);

    insert into public.user_credits (
        user_id, plan, balance, wallet_credit, daily_tokens_used, daily_quota_used,
        quota_wallet, starter_quota_granted, starter_quota_status, last_reset_date, updated_at
    )
    values (p_user_id, 'free', v_free_daily, 0, 0, 0, 0, false, 'unclaimed', v_today, v_now)
    on conflict (user_id) do nothing;

    select * into v_row
    from public.user_credits
    where user_id = p_user_id
    for update;

    if v_row.starter_quota_granted or v_row.starter_quota_status = 'granted' then
        return jsonb_build_object(
            'status', 'already_granted',
            'granted_units', 0,
            'quota_wallet', v_row.quota_wallet,
            'starter_quota_status', 'granted'
        );
    end if;

    -- 1. Disposable / temporary email domain check
    if v_block_disposable and coalesce(p_disposable_email, false) then
        v_denial_reason := 'disposable_email';
    end if;

    -- 2. Canonical email tombstone check (blocks Gmail +alias/dots and delete+re-register)
    if v_denial_reason is null then
        select count(*) into v_count
        from public.starter_quota_claims
        where email_hash = v_email_hash
          and status = 'granted';
        if v_count > 0 then
            v_denial_reason := 'email_already_claimed';
        end if;
    end if;

    -- 3. OAuth provider identity tombstone check (blocks changing OAuth email + re-register)
    if v_denial_reason is null and v_oauth_hash is not null then
        select count(*) into v_count
        from public.starter_quota_claims
        where oauth_identity_hash = v_oauth_hash
          and status = 'granted';
        if v_count > 0 then
            v_denial_reason := 'oauth_already_claimed';
        end if;
    end if;

    -- 4. Hardware / device ID lifetime cap
    if v_denial_reason is null and v_device_hash is not null then
        select count(*) into v_count
        from public.starter_quota_claims
        where device_id_hash = v_device_hash
          and status = 'granted';
        if v_count >= v_max_per_device then
            v_denial_reason := 'device_limit_reached';
        end if;
    end if;

    -- 5. Exact IP rolling window cap
    if v_denial_reason is null and v_ip_hash is not null then
        select count(*) into v_count
        from public.starter_quota_claims
        where ip_hash = v_ip_hash
          and status = 'granted'
          and created_at >= v_window_start;
        if v_count >= v_max_per_ip then
            v_denial_reason := 'ip_limit_reached';
        end if;
    end if;

    -- 6. IP subnet (/24 IPv4 or /48 IPv6) rolling window cap
    if v_denial_reason is null and v_subnet_hash is not null then
        select count(*) into v_count
        from public.starter_quota_claims
        where ip_subnet_hash = v_subnet_hash
          and status = 'granted'
          and created_at >= v_window_start;
        if v_count >= v_max_per_subnet then
            v_denial_reason := 'ip_limit_reached';
        end if;
    end if;

    -- Soft-deny: keep account active with 0 starter tokens and record audit entry.
    if v_denial_reason is not null then
        insert into public.starter_quota_claims (
            user_id, email_hash, oauth_identity_hash, device_id_hash, ip_hash, ip_subnet_hash,
            platform, granted_units, status, denial_reason, created_at
        )
        values (
            p_user_id, v_email_hash, v_oauth_hash, v_device_hash, v_ip_hash, v_subnet_hash,
            v_platform, 0, 'denied', v_denial_reason, v_now
        );

        update public.user_credits
        set starter_quota_status = 'denied',
            starter_quota_denied_reason = v_denial_reason,
            updated_at = v_now
        where user_id = p_user_id;

        return jsonb_build_object(
            'status', 'denied',
            'reason', v_denial_reason,
            'granted_units', 0,
            'quota_wallet', v_row.quota_wallet,
            'starter_quota_status', 'denied'
        );
    end if;

    -- Eligible: record permanent tombstone and grant starter quota.
    insert into public.starter_quota_claims (
        user_id, email_hash, oauth_identity_hash, device_id_hash, ip_hash, ip_subnet_hash,
        platform, granted_units, status, denial_reason, created_at
    )
    values (
        p_user_id, v_email_hash, v_oauth_hash, v_device_hash, v_ip_hash, v_subnet_hash,
        v_platform, v_free_starter_quota, 'granted', null, v_now
    );

    v_row.quota_wallet := v_row.quota_wallet + v_free_starter_quota;

    update public.user_credits
    set quota_wallet = v_row.quota_wallet,
        starter_quota_granted = true,
        starter_quota_status = 'granted',
        starter_quota_denied_reason = null,
        updated_at = v_now
    where user_id = p_user_id;

    if v_free_starter_quota > 0 then
        insert into public.credit_ledger (
            user_id, kind, daily_delta, wallet_delta, coin_delta, unit_delta, reference, note
        )
        values (
            p_user_id,
            'starter_bonus',
            0,
            0,
            0,
            v_free_starter_quota,
            'starter:claim',
            format('One-time %s welcome starter units', v_free_starter_quota)
        );
    end if;

    return jsonb_build_object(
        'status', 'granted',
        'granted_units', v_free_starter_quota,
        'quota_wallet', v_row.quota_wallet,
        'starter_quota_status', 'granted'
    );
end;
$$;

revoke all on function public.claim_starter_quota(uuid, text, text, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.claim_starter_quota(uuid, text, text, text, text, text, text, boolean) to service_role;
