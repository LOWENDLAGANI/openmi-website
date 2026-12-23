-- Click-to-Claim Email Compensation System
--
-- Replaces automatic crediting during broadcast sends with per-recipient
-- claim links emailed to users. Supports Wallet Coins, Permanent Token Wallet
-- (`quota_wallet`) tokens, and Paid/Ultra Pass days, with optional expiration.
--
-- Security:
--   - Raw claim tokens are never stored in Postgres; only their SHA-256 hex
--     digest (`token_hash`) is persisted.
--   - Each claim is locked to the intended recipient (`recipient_email` or
--     `recipient_user_id`), atomic via `FOR UPDATE`, and single-use.
--   - RLS is enabled and all table / RPC access is restricted to `service_role`.

-- ============================================================================
-- 1. Extend credit_ledger kind constraint with 'compensation_claim'
-- ============================================================================
alter table public.credit_ledger
    drop constraint if exists credit_ledger_kind_check;

alter table public.credit_ledger
    add constraint credit_ledger_kind_check
    check (kind in (
        'topup',
        'hour_charge',
        'hour_refund',
        'admin_grant',
        'admin_pass',
        'redeem_code',
        'referral_bonus',
        'coin_convert',
        'payment_convert',
        'token_charge',
        'quota_topup',
        'starter_bonus',
        'compensation_claim'
    ));

-- ============================================================================
-- 2. compensation_claims table
-- ============================================================================
create table if not exists public.compensation_claims (
    id uuid primary key default gen_random_uuid(),
    token_hash text not null unique,
    campaign_id text not null default '',
    recipient_email text not null,
    recipient_user_id uuid null references auth.users(id) on delete set null,
    coins bigint not null default 0 check (coins >= 0),
    tokens bigint not null default 0 check (tokens >= 0),
    pass_days integer not null default 0 check (pass_days >= 0),
    pass_tier text not null default 'paid' check (pass_tier in ('paid', 'ultra')),
    note text not null default '',
    expires_at timestamptz null,
    claimed_at timestamptz null,
    claimed_by uuid null references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    constraint compensation_claims_has_reward check (coins > 0 or tokens > 0 or pass_days > 0)
);

create index if not exists idx_compensation_claims_campaign_id
    on public.compensation_claims (campaign_id, created_at desc);

create index if not exists idx_compensation_claims_recipient_email
    on public.compensation_claims (recipient_email);

alter table public.compensation_claims enable row level security;

revoke all on table public.compensation_claims from public, anon, authenticated;
grant select, insert, update, delete on table public.compensation_claims to service_role;

-- ============================================================================
-- 3. claim_compensation RPC (atomic, recipient-locked, single-use)
-- ============================================================================
create or replace function public.claim_compensation(
    p_user_id uuid,
    p_user_email text,
    p_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_today date := (v_now at time zone 'utc')::date;
    v_hash text := lower(trim(coalesce(p_token_hash, '')));
    v_email text := lower(trim(coalesce(p_user_email, '')));
    v_claim public.compensation_claims%rowtype;
    v_user public.user_credits%rowtype;
    v_paid_daily integer := 15;
    v_pass_15_quota bigint := 25000000;
    v_pass_30_quota bigint := 50000000;
    v_ultra_30_quota bigint := 200000000;
    v_is_active_pass boolean := false;
    v_current_remaining bigint := 0;
    v_pass_units bigint := 0;
    v_debt_paid bigint := 0;
    v_net_tokens bigint := 0;
    v_net_pass_units bigint := 0;
    v_new_paid_until timestamptz := null;
    v_new_ultra_until timestamptz := null;
    v_new_plan text := 'free';
    v_new_balance integer := 0;
    v_owner_match boolean := false;
begin
    if v_hash = '' then
        return jsonb_build_object(
            'status', 'error',
            'error', 'invalid_token',
            'message', 'Missing compensation claim token.'
        );
    end if;

    select * into v_claim
    from public.compensation_claims
    where token_hash = v_hash
    for update;

    if not found then
        return jsonb_build_object(
            'status', 'error',
            'error', 'not_found',
            'message', 'This compensation link is invalid or does not exist.'
        );
    end if;

    v_owner_match := (v_claim.recipient_user_id is not null and v_claim.recipient_user_id = p_user_id)
        or (v_email <> '' and lower(trim(v_claim.recipient_email)) = v_email);

    if not v_owner_match then
        return jsonb_build_object(
            'status', 'error',
            'error', 'wrong_account',
            'message', 'This compensation link was issued for a different email address. Please sign in with the account that received the email.'
        );
    end if;

    if v_claim.claimed_at is not null then
        return jsonb_build_object(
            'status', 'error',
            'error', 'already_claimed',
            'message', 'You have already claimed this compensation.',
            'claimed_at', v_claim.claimed_at,
            'coins_granted', v_claim.coins,
            'tokens_granted', v_claim.tokens,
            'pass_days_granted', v_claim.pass_days,
            'pass_tier', v_claim.pass_tier
        );
    end if;

    if v_claim.expires_at is not null and v_claim.expires_at <= v_now then
        return jsonb_build_object(
            'status', 'error',
            'error', 'expired',
            'message', 'This compensation link has expired.',
            'expires_at', v_claim.expires_at
        );
    end if;

    -- Ensure user_credits row exists and starter quota is synced before locking.
    perform public.sync_user_daily_credits(p_user_id);

    select
        coalesce(paid_daily_credits, 15),
        coalesce(pass_15_quota, 25000000),
        coalesce(pass_30_quota, 50000000),
        coalesce(ultra_30_quota, 200000000)
    into v_paid_daily, v_pass_15_quota, v_pass_30_quota, v_ultra_30_quota
    from public.app_settings
    where id = 1;

    select * into v_user
    from public.user_credits
    where user_id = p_user_id
    for update;

    -- 1. Permanent token wallet grant (settles debt_units first, remainder -> quota_wallet)
    if v_claim.tokens > 0 then
        v_debt_paid := least(coalesce(v_user.debt_units, 0), v_claim.tokens);
        v_net_tokens := v_claim.tokens - v_debt_paid;
        v_user.debt_units := coalesce(v_user.debt_units, 0) - v_debt_paid;
        v_user.quota_wallet := coalesce(v_user.quota_wallet, 0) + v_net_tokens;
    end if;

    -- 2. Wallet Coins grant
    if v_claim.coins > 0 then
        v_user.wallet_credit := coalesce(v_user.wallet_credit, 0) + v_claim.coins;
    end if;

    -- 3. Optional Paid / Ultra Pass days grant
    if v_claim.pass_days > 0 then
        v_is_active_pass := (v_user.ultra_until is not null and v_user.ultra_until > v_now)
            or (v_user.paid_until is not null and v_user.paid_until > v_now);
        v_current_remaining := case when v_is_active_pass then greatest(0, coalesce(v_user.pass_quota_remaining, 0)) else 0 end;

        if v_claim.pass_tier = 'ultra' then
            v_new_ultra_until := greatest(coalesce(v_user.ultra_until, v_now), v_now) + make_interval(days => v_claim.pass_days);
            v_new_paid_until := greatest(coalesce(v_user.paid_until, v_new_ultra_until), v_new_ultra_until);
            v_pass_units := greatest(1, round(v_ultra_30_quota * (least(v_claim.pass_days, 30)::numeric / 30.0))::bigint);
            if v_claim.pass_days > 30 then
                v_pass_units := greatest(1, round(v_ultra_30_quota * (v_claim.pass_days::numeric / 30.0))::bigint);
            end if;
            v_new_plan := 'ultra';
            v_new_balance := greatest(coalesce(v_user.balance, 0), v_paid_daily * 10);
        else
            v_new_paid_until := greatest(coalesce(v_user.paid_until, v_now), v_now) + make_interval(days => v_claim.pass_days);
            v_new_ultra_until := v_user.ultra_until;
            if v_claim.pass_days >= 30 then
                v_pass_units := v_pass_30_quota;
            elsif v_claim.pass_days >= 15 then
                v_pass_units := v_pass_15_quota;
            else
                v_pass_units := greatest(1, round(v_pass_15_quota * (v_claim.pass_days::numeric / 15.0))::bigint);
            end if;
            v_new_plan := case when v_user.ultra_until is not null and v_user.ultra_until > v_now then 'ultra' else 'paid' end;
            v_new_balance := greatest(coalesce(v_user.balance, 0), v_paid_daily);
        end if;

        -- Settle any remaining debt from pass bonus units as well
        declare
            v_pass_debt bigint := least(coalesce(v_user.debt_units, 0), v_pass_units);
        begin
            v_debt_paid := v_debt_paid + v_pass_debt;
            v_user.debt_units := coalesce(v_user.debt_units, 0) - v_pass_debt;
            v_net_pass_units := v_pass_units - v_pass_debt;
        end;

        update public.user_credits
        set wallet_credit = v_user.wallet_credit,
            quota_wallet = v_user.quota_wallet,
            debt_units = v_user.debt_units,
            plan = v_new_plan,
            has_paid = true,
            paid_until = v_new_paid_until,
            ultra_until = v_new_ultra_until,
            pass_quota_remaining = v_current_remaining + v_net_pass_units,
            pass_quota_total = v_current_remaining + v_pass_units,
            balance = v_new_balance,
            last_reset_date = v_today,
            updated_at = v_now
        where user_id = p_user_id
        returning * into v_user;
    else
        update public.user_credits
        set wallet_credit = v_user.wallet_credit,
            quota_wallet = v_user.quota_wallet,
            debt_units = v_user.debt_units,
            updated_at = v_now
        where user_id = p_user_id
        returning * into v_user;
    end if;

    update public.compensation_claims
    set claimed_at = v_now,
        claimed_by = p_user_id
    where id = v_claim.id;

    insert into public.credit_ledger (
        user_id, kind, daily_delta, wallet_delta, coin_delta, unit_delta, reference, note
    )
    values (
        p_user_id,
        'compensation_claim',
        0,
        v_claim.coins,
        v_claim.coins,
        v_claim.tokens + v_pass_units,
        'comp:' || left(coalesce(nullif(v_claim.campaign_id, ''), v_claim.id::text), 64),
        left(coalesce(nullif(trim(v_claim.note), ''), 'Claimed email compensation'), 500)
    );

    if v_claim.pass_days > 0 then
        perform public.sync_user_daily_credits(p_user_id);
        select * into v_user from public.user_credits where user_id = p_user_id;
    end if;

    return jsonb_build_object(
        'status', 'ok',
        'claim_id', v_claim.id,
        'campaign_id', v_claim.campaign_id,
        'coins_granted', v_claim.coins,
        'tokens_granted', v_claim.tokens,
        'pass_days_granted', v_claim.pass_days,
        'pass_tier', v_claim.pass_tier,
        'pass_units_granted', v_pass_units,
        'debt_settled', v_debt_paid,
        'note', v_claim.note,
        'wallet_credit', v_user.wallet_credit,
        'quota_wallet', v_user.quota_wallet,
        'paid_until', v_user.paid_until,
        'ultra_until', v_user.ultra_until,
        'plan', v_user.plan
    );
end;
$$;

revoke all on function public.claim_compensation(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_compensation(uuid, text, text) to service_role;
