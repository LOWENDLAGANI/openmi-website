-- Percentage pricing discounts: global or user-specific, per-plan, first-purchase-only or
-- always-on, with an optional expiration. The single best matching discount (highest %,
-- user-specific preferred on ties) applies to displayed prices and checkout amounts.
--
-- Plans eligible for discounts: pass-15, pass-30, ultra-30. wallet-topup is never discounted.

-- ============================================================================
-- 1. Discount tables
-- ============================================================================
create table if not exists public.discounts (
    id uuid primary key default gen_random_uuid(),
    name text not null default '' check (char_length(name) <= 120),
    percent numeric(5, 2) not null check (percent > 0 and percent < 100),
    is_global boolean not null default false,
    first_purchase_only boolean not null default false,
    plan_ids text[] not null default array['pass-15', 'pass-30', 'ultra-30']::text[]
        check (
            coalesce(array_length(plan_ids, 1), 0) >= 1
            and plan_ids <@ array['pass-15', 'pass-30', 'ultra-30']::text[]
        ),
    expires_at timestamptz,
    active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.discount_users (
    discount_id uuid not null references public.discounts (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (discount_id, user_id)
);

create index if not exists idx_discount_users_user
    on public.discount_users (user_id);

create index if not exists idx_discounts_active_expires
    on public.discounts (active, expires_at);

alter table public.discounts enable row level security;
alter table public.discount_users enable row level security;
revoke all on public.discounts from public, anon, authenticated;
revoke all on public.discount_users from public, anon, authenticated;
grant select, insert, update, delete on public.discounts to service_role;
grant select, insert, update, delete on public.discount_users to service_role;

-- ============================================================================
-- 2. Snapshot discount details on intents and card orders for auditing
-- ============================================================================
alter table public.payment_intents
    add column if not exists base_myr numeric(10, 2),
    add column if not exists discount_id uuid references public.discounts (id) on delete set null,
    add column if not exists discount_percent numeric(5, 2) not null default 0,
    add column if not exists discount_first_purchase_only boolean not null default false;

alter table public.paygate_orders
    add column if not exists base_myr numeric(10, 2),
    add column if not exists discount_id uuid references public.discounts (id) on delete set null,
    add column if not exists discount_percent numeric(5, 2) not null default 0,
    add column if not exists discount_first_purchase_only boolean not null default false;

-- ============================================================================
-- 3. Helper functions
-- ============================================================================

-- True once the user has any completed paid order or paid status.
create or replace function public.user_has_prior_purchase(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.payment_requests
        where user_id = p_user_id
          and status in ('approved', 'converted')
    ) or exists (
        select 1
        from public.user_credits
        where user_id = p_user_id
          and has_paid = true
    );
$$;

revoke all on function public.user_has_prior_purchase(uuid) from public;
grant execute on function public.user_has_prior_purchase(uuid) to service_role;

-- Resolve the single best discount for a user + plan.
--   p_user_id IS NULL -> anonymous public preview: only global discounts are considered,
--                        and first-purchase-only global discounts are included ("from" price).
create or replace function public.get_checkout_discount(
    p_user_id uuid,
    p_plan_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_base numeric(10, 2);
    v_has_prior boolean := false;
    v_discount public.discounts%rowtype;
    v_is_user_specific boolean := false;
    v_found boolean := false;
    v_percent numeric(5, 2) := 0;
    v_final numeric(10, 2);
begin
    if p_plan_id = 'pass-15' then
        v_base := 14.99;
    elsif p_plan_id = 'pass-30' then
        v_base := 29.00;
    elsif p_plan_id = 'ultra-30' then
        v_base := 89.00;
    elsif p_plan_id = 'wallet-topup' then
        v_base := 1.00;
    else
        raise exception 'Unsupported plan_id: %', p_plan_id;
    end if;

    v_final := v_base;

    if p_plan_id <> 'wallet-topup' then
        if p_user_id is not null then
            v_has_prior := public.user_has_prior_purchase(p_user_id);
        end if;

        select d.*
        into v_discount
        from public.discounts d
        left join public.discount_users du
            on du.discount_id = d.id
           and p_user_id is not null
           and du.user_id = p_user_id
        where d.active = true
          and (d.expires_at is null or d.expires_at > v_now)
          and p_plan_id = any(d.plan_ids)
          and (
              d.is_global = true
              or (p_user_id is not null and du.user_id is not null)
          )
          and (
              d.first_purchase_only = false
              or p_user_id is null
              or v_has_prior = false
          )
        order by
            d.percent desc,
            (du.user_id is not null) desc,
            d.first_purchase_only asc,
            d.created_at asc
        limit 1;

        v_found := found;
        if v_found then
            v_is_user_specific := (v_discount.is_global = false);
            v_percent := v_discount.percent;
            v_final := greatest(0, round(v_base * (100 - v_percent) / 100.0, 2));
        end if;
    end if;

    return jsonb_build_object(
        'plan_id', p_plan_id,
        'base_myr', v_base,
        'final_myr', v_final,
        'percent', v_percent,
        'discount_id', case when v_found then v_discount.id else null end,
        'discount_name', case when v_found then v_discount.name else null end,
        'is_global', case when v_found then v_discount.is_global else null end,
        'is_user_specific', case when v_found then v_is_user_specific else null end,
        'first_purchase_only', case when v_found then v_discount.first_purchase_only else null end,
        'expires_at', case when v_found then v_discount.expires_at else null end,
        'preview', p_user_id is null
    );
end;
$$;

revoke all on function public.get_checkout_discount(uuid, text) from public;
grant execute on function public.get_checkout_discount(uuid, text) to service_role;

-- Pricing payload for the public `/discounts` Edge Function and checkout flows.
create or replace function public.get_checkout_pricing(p_user_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_plans jsonb := '{}'::jsonb;
    v_plan text;
begin
    foreach v_plan in array array['pass-15', 'pass-30', 'ultra-30', 'wallet-topup'] loop
        v_plans := v_plans || jsonb_build_object(
            v_plan,
            public.get_checkout_discount(p_user_id, v_plan)
        );
    end loop;

    return jsonb_build_object(
        'authenticated', p_user_id is not null,
        'first_purchase_eligible',
            case when p_user_id is null then null else not public.user_has_prior_purchase(p_user_id) end,
        'plans', v_plans
    );
end;
$$;

revoke all on function public.get_checkout_pricing(uuid) from public;
grant execute on function public.get_checkout_pricing(uuid) to service_role;

-- ============================================================================
-- 4. create_or_get_payment_intent: apply the user's effective discount
-- ============================================================================
create or replace function public.create_or_get_payment_intent(
    p_user_id uuid,
    p_plan_id text
)
returns public.payment_intents
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_pricing jsonb;
    v_base numeric(10, 2);
    v_expected numeric(10, 2);
    v_discount_id uuid;
    v_discount_percent numeric(5, 2) := 0;
    v_first_only boolean := false;
    v_existing public.payment_intents%rowtype;
    v_chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    v_rand bytea;
    v_code text;
    v_i integer;
    v_attempt integer := 0;
begin
    if p_plan_id is null or p_plan_id not in ('pass-15', 'pass-30', 'ultra-30', 'wallet-topup') then
        raise exception 'Unsupported plan_id for payment intent: %', p_plan_id;
    end if;

    v_pricing := public.get_checkout_discount(p_user_id, p_plan_id);
    v_base := coalesce((v_pricing ->> 'base_myr')::numeric, 0);
    v_expected := coalesce((v_pricing ->> 'final_myr')::numeric, v_base);
    v_discount_id := nullif(v_pricing ->> 'discount_id', '')::uuid;
    v_discount_percent := coalesce((v_pricing ->> 'percent')::numeric, 0);
    v_first_only :=
        coalesce((v_pricing ->> 'first_purchase_only')::boolean, false)
        and v_discount_percent > 0;

    select * into v_existing
    from public.payment_intents
    where user_id = p_user_id
      and plan_id = p_plan_id
      and status = 'pending'
      and expires_at > v_now + interval '30 minutes'
    order by created_at desc
    limit 1;

    if found then
        -- Refresh the quote so an expired, newly available, or consumed discount is reflected
        -- the next time the user opens the checkout modal.
        update public.payment_intents
        set expected_myr = v_expected,
            base_myr = v_base,
            discount_id = v_discount_id,
            discount_percent = v_discount_percent,
            discount_first_purchase_only = v_first_only
        where id = v_existing.id
        returning * into v_existing;
        return v_existing;
    end if;

    -- A first-purchase-only discount can only back one uncompleted checkout at a time.
    -- Drop any stale/other pending intents carrying a first-purchase discount so one user
    -- cannot hold (or later pay) discounted quotes for multiple plans at once.
    if v_first_only then
        delete from public.payment_intents
        where user_id = p_user_id
          and status = 'pending'
          and discount_first_purchase_only = true;
    end if;

    loop
        v_attempt := v_attempt + 1;
        if v_attempt > 20 then
            raise exception 'Failed to generate unique payment intent code.';
        end if;
        v_rand := extensions.gen_random_bytes(6);
        v_code := 'OM-';
        for v_i in 0..5 loop
            v_code := v_code || substr(v_chars, 1 + (get_byte(v_rand, v_i) % length(v_chars)), 1);
        end loop;

        begin
            insert into public.payment_intents (
                code, user_id, plan_id, expected_myr, status, expires_at,
                base_myr, discount_id, discount_percent, discount_first_purchase_only
            )
            values (
                v_code, p_user_id, p_plan_id, v_expected, 'pending',
                v_now + interval '24 hours',
                v_base, v_discount_id, v_discount_percent, v_first_only
            )
            returning * into v_existing;
            return v_existing;
        exception when unique_violation then
            -- retry with another random code
        end;
    end loop;
end;
$$;

revoke all on function public.create_or_get_payment_intent(uuid, text) from public;
grant execute on function public.create_or_get_payment_intent(uuid, text) to service_role;

-- ============================================================================
-- 5. submit_payment_request: accept the discounted minimum amount
-- ============================================================================
create or replace function public.submit_payment_request(
    p_user_id uuid,
    p_plan_id text,
    p_amount_myr numeric,
    p_reference text,
    p_note text,
    p_receipt_path text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_ref text := trim(coalesce(p_reference, ''));
    v_note text := left(trim(coalesce(p_note, '')), 500);
    v_path text := trim(coalesce(p_receipt_path, ''));
    v_min_amount numeric(10, 2);
    v_pricing jsonb;
    v_final numeric(10, 2);
    v_pending_count integer;
    v_existing_id uuid;
    v_inserted public.payment_requests%rowtype;
begin
    if p_user_id is null then
        raise exception 'Authentication required';
    end if;

    if p_plan_id = 'wallet-topup' then
        v_min_amount := 0.01;
    elsif p_plan_id in ('pass-15', 'pass-30', 'ultra-30') then
        v_pricing := public.get_checkout_discount(p_user_id, p_plan_id);
        v_final := coalesce((v_pricing ->> 'final_myr')::numeric, null);
        if v_final is null then
            raise exception 'Invalid plan. Choose pass-15, pass-30, ultra-30, or wallet-topup.';
        end if;
        -- Same 5% currency/fee tolerance as before, applied to the discounted price.
        v_min_amount := greatest(0.01, round(v_final * 0.95, 2));
    else
        raise exception 'Invalid plan. Choose pass-15, pass-30, ultra-30, or wallet-topup.';
    end if;

    if char_length(v_ref) < 1 or char_length(v_ref) > 120 then
        raise exception 'Payment reference is required (1-120 characters).';
    end if;

    if p_amount_myr is null or p_amount_myr < v_min_amount or p_amount_myr > 100000 then
        if p_plan_id = 'wallet-topup' then
            raise exception 'Amount must be greater than 0.';
        else
            raise exception 'Amount must be at least RM % for %.', v_min_amount, p_plan_id;
        end if;
    end if;

    if position(p_user_id::text || '/' in v_path) <> 1 then
        raise exception 'Invalid receipt path.';
    end if;

    perform pg_advisory_xact_lock(hashtext(lower(v_ref)));

    select id into v_existing_id
    from public.payment_requests
    where lower(trim(reference)) = lower(v_ref)
      and status <> 'rejected'
    limit 1;

    if v_existing_id is not null then
        raise exception 'This payment reference has already been submitted.';
    end if;

    select count(*) into v_pending_count
    from public.payment_requests
    where user_id = p_user_id
      and status = 'pending';

    if v_pending_count >= 5 then
        raise exception 'You already have 5 pending receipts awaiting review.';
    end if;

    insert into public.payment_requests (
        user_id, plan_id, amount_myr, reference, note, receipt_path
    )
    values (
        p_user_id, p_plan_id, round(p_amount_myr, 2), v_ref, v_note, v_path
    )
    returning * into v_inserted;

    return to_jsonb(v_inserted);
end;
$$;

revoke all on function public.submit_payment_request(uuid, text, numeric, text, text, text) from public;
grant execute on function public.submit_payment_request(uuid, text, numeric, text, text, text) to service_role;
