-- Automatically grant the one-time free starter quota (default 2,000,000 units)
-- to every user the moment they enter `auth.users`, regardless of email
-- verification status or whether they have opened the app/dashboard yet.
--
-- Also backfills all existing `auth.users` rows that do not yet have a
-- `public.user_credits` row (or still have `starter_quota_granted = false`),
-- while ensuring nobody who already received their one-time grant is double-credited.

-- ============================================================================
-- 1. Trigger function: grant one-time starter quota immediately on auth.users insert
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
    v_free_starter_quota bigint := 2000000;
    v_inserted_user_id uuid;
begin
    select
        coalesce(free_daily_credits, 6),
        greatest(0, coalesce(free_starter_quota, 2000000))
    into v_free_daily, v_free_starter_quota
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
        v_free_starter_quota,
        true,
        v_today,
        v_now
    )
    on conflict (user_id) do nothing
    returning user_id into v_inserted_user_id;

    if v_inserted_user_id is not null and v_free_starter_quota > 0 then
        insert into public.credit_ledger (
            user_id,
            kind,
            daily_delta,
            wallet_delta,
            coin_delta,
            unit_delta,
            reference,
            note
        )
        values (
            new.id,
            'starter_bonus',
            0,
            0,
            0,
            v_free_starter_quota,
            'starter:signup',
            format('One-time %s welcome starter units', v_free_starter_quota)
        );
    end if;

    return new;
end;
$$;

revoke all on function public.handle_new_auth_user_starter_quota() from public, anon, authenticated;

drop trigger if exists trg_grant_starter_quota_on_auth_signup on auth.users;
create trigger trg_grant_starter_quota_on_auth_signup
    after insert on auth.users
    for each row
    execute function public.handle_new_auth_user_starter_quota();

-- ============================================================================
-- 2. Backfill existing auth.users who have not received the one-time starter grant
-- ============================================================================
do $$
declare
    v_now timestamptz := now();
    v_today date := (v_now at time zone 'utc')::date;
    v_free_daily integer := 6;
    v_free_starter_quota bigint := 2000000;
begin
    select
        coalesce(free_daily_credits, 6),
        greatest(0, coalesce(free_starter_quota, 2000000))
    into v_free_daily, v_free_starter_quota
    from public.app_settings
    where id = 1;

    -- 2a. Users in auth.users with no user_credits row yet
    with newly_created as (
        insert into public.user_credits (
            user_id,
            plan,
            balance,
            wallet_credit,
            daily_tokens_used,
            daily_quota_used,
            quota_wallet,
            starter_quota_granted,
            last_reset_date,
            updated_at
        )
        select
            u.id,
            'free',
            v_free_daily,
            0,
            0,
            0,
            v_free_starter_quota,
            true,
            v_today,
            v_now
        from auth.users u
        left join public.user_credits c on c.user_id = u.id
        where c.user_id is null
        on conflict (user_id) do nothing
        returning user_id
    )
    insert into public.credit_ledger (
        user_id,
        kind,
        daily_delta,
        wallet_delta,
        coin_delta,
        unit_delta,
        reference,
        note
    )
    select
        user_id,
        'starter_bonus',
        0,
        0,
        0,
        v_free_starter_quota,
        'starter:backfill',
        format('One-time %s welcome starter units', v_free_starter_quota)
    from newly_created
    where v_free_starter_quota > 0;

    -- 2b. Users with an existing user_credits row where starter_quota_granted is still false
    with updated_rows as (
        update public.user_credits
        set quota_wallet = quota_wallet + v_free_starter_quota,
            starter_quota_granted = true,
            updated_at = v_now
        where starter_quota_granted = false
        returning user_id
    )
    insert into public.credit_ledger (
        user_id,
        kind,
        daily_delta,
        wallet_delta,
        coin_delta,
        unit_delta,
        reference,
        note
    )
    select
        user_id,
        'starter_bonus',
        0,
        0,
        0,
        v_free_starter_quota,
        'starter:backfill',
        format('One-time %s welcome starter units', v_free_starter_quota)
    from updated_rows
    where v_free_starter_quota > 0;
end;
$$;
