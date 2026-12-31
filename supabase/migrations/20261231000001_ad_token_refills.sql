-- ============================================================================
-- Ad-Supported Free Token Refill System (/refill)
-- ============================================================================
-- Allows non-paying (Starter) users to claim +100,000 permanent tokens every
-- 30 seconds (up to 10 claims / 1,000,000 tokens per rolling 24-hour window)
-- via openmi.space/refill.
-- Users who have ever paid (has_paid = true) or hold an active Pass are exempt
-- from ads and do not use the ad-supported refill flow.
-- ============================================================================

-- 1. Extend credit_ledger kind constraint with 'ad_refill'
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
        'compensation_claim',
        'ad_refill'
    ));

-- 2. ad_refill_claims table
create table if not exists public.ad_refill_claims (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    tokens_granted bigint not null check (tokens_granted > 0),
    ip_hash text,
    platform text not null default 'web',
    claimed_at timestamptz not null default now()
);

create index if not exists idx_ad_refill_claims_user_time
    on public.ad_refill_claims (user_id, claimed_at desc);

create index if not exists idx_ad_refill_claims_ip_time
    on public.ad_refill_claims (ip_hash, claimed_at desc)
    where ip_hash is not null;

alter table public.ad_refill_claims enable row level security;

drop policy if exists "ad_refill_claims_service_all" on public.ad_refill_claims;
create policy "ad_refill_claims_service_all"
    on public.ad_refill_claims
    for all
    to service_role
    using (true)
    with check (true);

drop policy if exists "ad_refill_claims_user_select_own" on public.ad_refill_claims;
create policy "ad_refill_claims_user_select_own"
    on public.ad_refill_claims
    for select
    to authenticated
    using (auth.uid() = user_id);

-- 3. Read-only status RPC: get_ad_refill_status
create or replace function public.get_ad_refill_status(
    p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_reward bigint := 100000;
    v_cooldown_seconds int := 30;
    v_max_per_day int := 10;
    v_max_tokens_per_day bigint := 1000000;
    v_user record;
    v_is_ad_free boolean := false;
    v_claims_24h int := 0;
    v_tokens_24h bigint := 0;
    v_last_claimed timestamptz := null;
    v_oldest_in_24h timestamptz := null;
    v_cooldown_until timestamptz := null;
    v_daily_until timestamptz := null;
    v_next_eligible timestamptz := null;
    v_can_claim boolean := false;
    v_reason text := null;
begin
    select
        coalesce(has_paid, false) as has_paid,
        paid_until,
        ultra_until,
        coalesce(quota_wallet, 0) as quota_wallet,
        coalesce(debt_units, 0) as debt_units
    into v_user
    from public.user_credits
    where user_id = p_user_id;

    if found then
        v_is_ad_free := v_user.has_paid
            or (v_user.paid_until is not null and v_user.paid_until > v_now)
            or (v_user.ultra_until is not null and v_user.ultra_until > v_now);
    end if;

    select
        count(*)::int,
        coalesce(sum(tokens_granted), 0)::bigint,
        max(claimed_at),
        min(claimed_at)
    into v_claims_24h, v_tokens_24h, v_last_claimed, v_oldest_in_24h
    from public.ad_refill_claims
    where user_id = p_user_id
      and claimed_at > v_now - interval '24 hours';

    if v_last_claimed is not null then
        v_cooldown_until := v_last_claimed + make_interval(secs => v_cooldown_seconds);
    end if;

    if (v_claims_24h >= v_max_per_day or v_tokens_24h >= v_max_tokens_per_day) and v_oldest_in_24h is not null then
        v_daily_until := v_oldest_in_24h + interval '24 hours';
    end if;

    if v_cooldown_until is not null and v_cooldown_until > v_now then
        v_next_eligible := v_cooldown_until;
        v_reason := 'cooldown';
    end if;

    if v_daily_until is not null and v_daily_until > v_now then
        if v_next_eligible is null or v_daily_until > v_next_eligible then
            v_next_eligible := v_daily_until;
            v_reason := 'daily_limit';
        end if;
    end if;

    if v_is_ad_free then
        v_can_claim := false;
        v_reason := 'paid_exempt';
    else
        v_can_claim := (v_next_eligible is null or v_next_eligible <= v_now);
    end if;

    return jsonb_build_object(
        'can_claim', v_can_claim,
        'reason', v_reason,
        'is_ad_free', v_is_ad_free,
        'reward_tokens', v_reward,
        'cooldown_seconds', v_cooldown_seconds,
        'max_claims_per_day', v_max_per_day,
        'max_tokens_per_day', v_max_tokens_per_day,
        'claims_last_24h', v_claims_24h,
        'tokens_last_24h', v_tokens_24h,
        'remaining_today', greatest(0, v_max_per_day - v_claims_24h),
        'last_claimed_at', v_last_claimed,
        'next_eligible_at', v_next_eligible,
        'quota_wallet', coalesce(v_user.quota_wallet, 0),
        'debt_units', coalesce(v_user.debt_units, 0)
    );
end;
$$;

-- 4. Atomic claim RPC: claim_ad_refill
create or replace function public.claim_ad_refill(
    p_user_id uuid,
    p_ip_hash text default null,
    p_platform text default 'web'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_reward bigint := 100000;
    v_cooldown_seconds int := 30;
    v_max_per_day int := 10;
    v_max_tokens_per_day bigint := 1000000;
    v_user record;
    v_is_ad_free boolean := false;
    v_claims_24h int := 0;
    v_tokens_24h bigint := 0;
    v_last_claimed timestamptz := null;
    v_oldest_in_24h timestamptz := null;
    v_cooldown_until timestamptz := null;
    v_daily_until timestamptz := null;
    v_debt_settled bigint := 0;
    v_net_tokens bigint := 0;
    v_new_quota bigint := 0;
    v_new_debt bigint := 0;
    v_next_eligible timestamptz := null;
begin
    -- Serialize concurrent refill attempts for the same user
    perform pg_advisory_xact_lock(hashtext('ad_refill:' || p_user_id::text));

    -- Ensure user_credits row exists
    insert into public.user_credits (user_id)
    values (p_user_id)
    on conflict (user_id) do nothing;

    select
        user_id,
        coalesce(has_paid, false) as has_paid,
        paid_until,
        ultra_until,
        coalesce(quota_wallet, 0) as quota_wallet,
        coalesce(debt_units, 0) as debt_units
    into v_user
    from public.user_credits
    where user_id = p_user_id
    for update;

    v_is_ad_free := v_user.has_paid
        or (v_user.paid_until is not null and v_user.paid_until > v_now)
        or (v_user.ultra_until is not null and v_user.ultra_until > v_now);

    if v_is_ad_free then
        return jsonb_build_object(
            'status', 'paid_exempt',
            'is_ad_free', true,
            'granted_units', 0,
            'quota_wallet', v_user.quota_wallet,
            'reward_tokens', v_reward,
            'cooldown_seconds', v_cooldown_seconds,
            'max_claims_per_day', v_max_per_day,
            'max_tokens_per_day', v_max_tokens_per_day
        );
    end if;

    select
        count(*)::int,
        coalesce(sum(tokens_granted), 0)::bigint,
        max(claimed_at),
        min(claimed_at)
    into v_claims_24h, v_tokens_24h, v_last_claimed, v_oldest_in_24h
    from public.ad_refill_claims
    where user_id = p_user_id
      and claimed_at > v_now - interval '24 hours';

    if (v_claims_24h >= v_max_per_day or v_tokens_24h >= v_max_tokens_per_day) and v_oldest_in_24h is not null then
        v_daily_until := v_oldest_in_24h + interval '24 hours';
        if v_daily_until > v_now then
            return jsonb_build_object(
                'status', 'daily_limit',
                'is_ad_free', false,
                'granted_units', 0,
                'quota_wallet', v_user.quota_wallet,
                'claims_last_24h', v_claims_24h,
                'tokens_last_24h', v_tokens_24h,
                'max_claims_per_day', v_max_per_day,
                'max_tokens_per_day', v_max_tokens_per_day,
                'remaining_today', 0,
                'next_eligible_at', v_daily_until,
                'reward_tokens', v_reward,
                'cooldown_seconds', v_cooldown_seconds
            );
        end if;
    end if;

    if v_last_claimed is not null then
        v_cooldown_until := v_last_claimed + make_interval(secs => v_cooldown_seconds);
        if v_cooldown_until > v_now then
            return jsonb_build_object(
                'status', 'cooldown',
                'is_ad_free', false,
                'granted_units', 0,
                'quota_wallet', v_user.quota_wallet,
                'claims_last_24h', v_claims_24h,
                'tokens_last_24h', v_tokens_24h,
                'max_claims_per_day', v_max_per_day,
                'max_tokens_per_day', v_max_tokens_per_day,
                'remaining_today', greatest(0, v_max_per_day - v_claims_24h),
                'next_eligible_at', v_cooldown_until,
                'reward_tokens', v_reward,
                'cooldown_seconds', v_cooldown_seconds
            );
        end if;
    end if;

    -- Settle any pending debt_units first, remainder goes to quota_wallet
    if v_user.debt_units > 0 then
        v_debt_settled := least(v_user.debt_units, v_reward);
        v_new_debt := v_user.debt_units - v_debt_settled;
        v_net_tokens := v_reward - v_debt_settled;
    else
        v_new_debt := 0;
        v_net_tokens := v_reward;
    end if;

    v_new_quota := v_user.quota_wallet + v_net_tokens;

    update public.user_credits
    set
        quota_wallet = v_new_quota,
        debt_units = v_new_debt,
        updated_at = v_now
    where user_id = p_user_id;

    insert into public.ad_refill_claims (user_id, tokens_granted, ip_hash, platform, claimed_at)
    values (p_user_id, v_reward, p_ip_hash, coalesce(nullif(p_platform, ''), 'web'), v_now);

    insert into public.credit_ledger (
        user_id, kind, daily_delta, wallet_delta, coin_delta, unit_delta, reference, note
    )
    values (
        p_user_id,
        'ad_refill',
        0,
        0,
        0,
        v_reward,
        'ad_refill',
        format('Ad-supported free token refill (+%s tokens)', v_reward)
    );

    v_claims_24h := v_claims_24h + 1;
    v_tokens_24h := v_tokens_24h + v_reward;
    v_next_eligible := v_now + make_interval(secs => v_cooldown_seconds);
    if v_claims_24h >= v_max_per_day and v_oldest_in_24h is not null then
        v_daily_until := v_oldest_in_24h + interval '24 hours';
        if v_daily_until > v_next_eligible then
            v_next_eligible := v_daily_until;
        end if;
    end if;

    return jsonb_build_object(
        'status', 'granted',
        'is_ad_free', false,
        'granted_units', v_reward,
        'debt_settled', v_debt_settled,
        'quota_wallet', v_new_quota,
        'debt_units', v_new_debt,
        'claims_last_24h', v_claims_24h,
        'tokens_last_24h', v_tokens_24h,
        'max_claims_per_day', v_max_per_day,
        'max_tokens_per_day', v_max_tokens_per_day,
        'remaining_today', greatest(0, v_max_per_day - v_claims_24h),
        'next_eligible_at', v_next_eligible,
        'reward_tokens', v_reward,
        'cooldown_seconds', v_cooldown_seconds
    );
end;
$$;

revoke all on function public.get_ad_refill_status(uuid) from public, anon, authenticated;
grant execute on function public.get_ad_refill_status(uuid) to service_role;

revoke all on function public.claim_ad_refill(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_ad_refill(uuid, text, text) to service_role;
