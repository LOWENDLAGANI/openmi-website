-- PayGate.to card gateway (Visa / Mastercard / Apple Pay / Google Pay in USD, settles as USDC on Polygon).
-- Replaces the Card2Crypto checkout: renames its order table and admin toggle, allows
-- 'paygate' as a payment_requests source, and provides an idempotent fulfillment RPC.

-- 1. Allow 'paygate' as a payment_requests source. Keep 'card2crypto' so historical rows stay valid.
alter table public.payment_requests
    drop constraint if exists payment_requests_source_check;

alter table public.payment_requests
    add constraint payment_requests_source_check
    check (source in ('manual', 'sociabuzz_webhook', 'card2crypto', 'paygate'));

-- 2. Rename the admin toggle so PayGate.to can be switched off without a redeploy.
do $$
begin
    if exists (
        select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'app_settings' and column_name = 'card2crypto_enabled'
    ) and not exists (
        select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'app_settings' and column_name = 'paygate_enabled'
    ) then
        alter table public.app_settings rename column card2crypto_enabled to paygate_enabled;
    elsif not exists (
        select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'app_settings' and column_name = 'paygate_enabled'
    ) then
        alter table public.app_settings
            add column paygate_enabled boolean not null default false;
    end if;
end $$;

-- 3. Per-order tracking. The callback is an unauthenticated GET, so each order carries its own
--    secret key and the handler verifies PayGate.to's signature and re-checks payment-status.php
--    before granting.
do $$
begin
    if to_regclass('public.card2crypto_orders') is not null
       and to_regclass('public.paygate_orders') is null then
        alter table public.card2crypto_orders rename to paygate_orders;
    end if;
end $$;

create table if not exists public.paygate_orders (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    plan_id text not null check (plan_id in ('pass-15', 'pass-30', 'ultra-30')),
    amount_myr numeric(10, 2) not null check (amount_myr >= 0),
    amount_usd numeric(10, 2) not null check (amount_usd >= 0),
    callback_key text not null,
    address_in text,
    polygon_address_in text,
    ipn_token text,
    checkout_url text,
    status text not null default 'pending' check (status in ('pending', 'paid', 'underpaid', 'failed', 'expired')),
    value_coin numeric(20, 8),
    txid text,
    payment_request_id uuid references public.payment_requests (id) on delete set null,
    created_at timestamptz not null default now(),
    paid_at timestamptz
);

do $$
begin
    if to_regclass('public.idx_card2crypto_orders_user_created') is not null
       and to_regclass('public.idx_paygate_orders_user_created') is null then
        alter index public.idx_card2crypto_orders_user_created rename to idx_paygate_orders_user_created;
    end if;
    if to_regclass('public.idx_card2crypto_orders_status_created') is not null
       and to_regclass('public.idx_paygate_orders_status_created') is null then
        alter index public.idx_card2crypto_orders_status_created rename to idx_paygate_orders_status_created;
    end if;
end $$;

create index if not exists idx_paygate_orders_user_created
    on public.paygate_orders (user_id, created_at desc);

create index if not exists idx_paygate_orders_status_created
    on public.paygate_orders (status, created_at asc);

alter table public.paygate_orders enable row level security;
revoke all on public.paygate_orders from public, anon, authenticated;
grant select on public.paygate_orders to authenticated;
grant select, insert, update, delete on public.paygate_orders to service_role;

drop policy if exists "users_read_own_card2crypto_orders" on public.paygate_orders;
drop policy if exists "users_read_own_paygate_orders" on public.paygate_orders;
create policy "users_read_own_paygate_orders"
    on public.paygate_orders
    for select
    to authenticated
    using (auth.uid() = user_id);

-- 4. Idempotent fulfillment. Reuses review_payment_request so pass stacking, Ultra expiry,
--    bundle units and debt settlement stay identical to the SociaBuzz and manual flows.
create or replace function public.fulfill_paygate_order(
    p_order_id uuid,
    p_value_coin numeric default null,
    p_txid text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now timestamptz := now();
    v_order public.paygate_orders%rowtype;
    v_myr_per_usd numeric(10, 4) := 4.45;
    v_note text;
    v_pr public.payment_requests%rowtype;
    v_result jsonb;
begin
    select * into v_order
    from public.paygate_orders
    where id = p_order_id
    for update;

    if not found then
        return jsonb_build_object('status', 'not_found', 'order_id', p_order_id);
    end if;

    if v_order.status = 'paid' then
        return jsonb_build_object(
            'status', 'duplicate_already_paid',
            'order_id', p_order_id,
            'payment_request_id', v_order.payment_request_id
        );
    end if;

    -- A payment that settles below 75% of the quoted USD price grants nothing.
    if p_value_coin is null or p_value_coin < (v_order.amount_usd * 0.75) then
        update public.paygate_orders
        set status = 'underpaid',
            value_coin = p_value_coin,
            txid = left(coalesce(p_txid, ''), 200)
        where id = p_order_id;

        return jsonb_build_object(
            'status', 'underpaid',
            'order_id', p_order_id,
            'expected_usd', v_order.amount_usd,
            'value_coin', p_value_coin
        );
    end if;

    select coalesce(myr_per_usd, 4.45) into v_myr_per_usd
    from public.app_settings
    where id = 1;

    v_note := left(format(
        'PayGate.to order %s settled %s USDC (quoted USD %s, order MYR %s @ %s MYR/USD)',
        v_order.id::text,
        trim(to_char(coalesce(p_value_coin, 0), 'FM999999990.00000000')),
        trim(to_char(v_order.amount_usd, 'FM999999990.00')),
        trim(to_char(v_order.amount_myr, 'FM999999990.00')),
        trim(to_char(v_myr_per_usd, 'FM999999990.0000'))
    ), 500);

    insert into public.payment_requests (
        user_id, plan_id, amount_myr, reference, note, receipt_path, status, source
    ) values (
        v_order.user_id,
        v_order.plan_id,
        v_order.amount_myr,
        'PG-' || v_order.id::text,
        v_note,
        '',
        'pending',
        'paygate'
    )
    returning * into v_pr;

    v_result := public.review_payment_request(
        v_pr.id,
        'approved',
        v_note,
        0,
        'paygate',
        null
    );

    update public.paygate_orders
    set status = 'paid',
        value_coin = p_value_coin,
        txid = left(coalesce(p_txid, ''), 200),
        payment_request_id = v_pr.id,
        paid_at = v_now
    where id = p_order_id;

    return jsonb_build_object(
        'status', 'paid',
        'order_id', p_order_id,
        'payment_request_id', v_pr.id,
        'granted', v_result
    );
end;
$$;

revoke all on function public.fulfill_paygate_order(uuid, numeric, text) from public;
grant execute on function public.fulfill_paygate_order(uuid, numeric, text) to service_role;

-- 5. Retire the Card2Crypto-only RPC now that the Edge Function uses PayGate.to.
drop function if exists public.fulfill_card2crypto_order(uuid, numeric, text);
