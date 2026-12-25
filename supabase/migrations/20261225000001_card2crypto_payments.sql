-- Card2Crypto payment option (USD card / Apple Pay / Google Pay checkout, settles as USDC on Polygon).
-- Adds order tracking, an idempotent fulfillment RPC that reuses review_payment_request,
-- and an admin toggle in app_settings.

-- 1. Allow 'card2crypto' as a payment_requests source.
alter table public.payment_requests
    drop constraint if exists payment_requests_source_check;

alter table public.payment_requests
    add constraint payment_requests_source_check
    check (source in ('manual', 'sociabuzz_webhook', 'card2crypto'));

-- 2. Admin toggle so Card2Crypto can be switched off without a redeploy.
alter table public.app_settings
    add column if not exists card2crypto_enabled boolean not null default false;

-- 3. Per-order tracking. The callback is an unauthenticated GET, so each order carries its own
--    secret key and the handler always re-verifies against payment-status.php before granting.
create table if not exists public.card2crypto_orders (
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

create index if not exists idx_card2crypto_orders_user_created
    on public.card2crypto_orders (user_id, created_at desc);

create index if not exists idx_card2crypto_orders_status_created
    on public.card2crypto_orders (status, created_at asc);

alter table public.card2crypto_orders enable row level security;
revoke all on public.card2crypto_orders from public, anon, authenticated;
grant select on public.card2crypto_orders to authenticated;
grant select, insert, update, delete on public.card2crypto_orders to service_role;

drop policy if exists "users_read_own_card2crypto_orders" on public.card2crypto_orders;
create policy "users_read_own_card2crypto_orders"
    on public.card2crypto_orders
    for select
    to authenticated
    using (auth.uid() = user_id);

-- 4. Idempotent fulfillment. Reuses review_payment_request so pass stacking, Ultra expiry,
--    bundle units and debt settlement stay identical to the SociaBuzz and manual flows.
create or replace function public.fulfill_card2crypto_order(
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
    v_order public.card2crypto_orders%rowtype;
    v_myr_per_usd numeric(10, 4) := 4.45;
    v_note text;
    v_pr public.payment_requests%rowtype;
    v_result jsonb;
begin
    select * into v_order
    from public.card2crypto_orders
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
        update public.card2crypto_orders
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
        'Card2Crypto order %s settled %s USDC (quoted USD %s, order MYR %s @ %s MYR/USD)',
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
        'C2C-' || v_order.id::text,
        v_note,
        '',
        'pending',
        'card2crypto'
    )
    returning * into v_pr;

    v_result := public.review_payment_request(
        v_pr.id,
        'approved',
        v_note,
        0,
        'card2crypto',
        null
    );

    update public.card2crypto_orders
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

revoke all on function public.fulfill_card2crypto_order(uuid, numeric, text) from public;
grant execute on function public.fulfill_card2crypto_order(uuid, numeric, text) to service_role;
