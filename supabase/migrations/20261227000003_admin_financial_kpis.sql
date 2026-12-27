-- Accurate SQL-side aggregation for Admin Panel 30-day financial KPIs
-- (Gross Revenue, Quota Units, Estimated Upstream AI Spend / COGS, and Gross Margin).
-- Avoids PostgREST's 1,000-row default response cap on credit_ledger and payment_requests.

create index if not exists idx_payment_requests_status_decided
    on public.payment_requests (status, decided_at desc);

create or replace function public.admin_financial_kpis(
    p_days integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_days integer := least(365, greatest(1, coalesce(p_days, 30)));
    v_since timestamptz := now() - make_interval(days => v_days);
    v_gross_revenue_myr numeric(14, 2) := 0;
    v_approved_payments_count bigint := 0;
    v_total_units bigint := 0;
    v_token_charge_count bigint := 0;
    v_cogs_usd_per_m numeric(10, 4) := 0.50;
    v_myr_per_usd numeric(10, 4) := 4.45;
begin
    select
        coalesce(sum(greatest(0, coalesce(pr.amount_myr, 0))), 0)::numeric(14, 2),
        count(*)::bigint
    into
        v_gross_revenue_myr,
        v_approved_payments_count
    from public.payment_requests as pr
    where pr.status in ('approved', 'converted')
      and coalesce(pr.decided_at, pr.created_at) >= v_since;

    select
        coalesce(
            sum(
                case
                    when coalesce(ledger.unit_delta, 0) <> 0 then abs(ledger.unit_delta)
                    else abs(coalesce(ledger.wallet_delta, 0))
                end
            ),
            0
        )::bigint,
        count(*)::bigint
    into
        v_total_units,
        v_token_charge_count
    from public.credit_ledger as ledger
    where ledger.kind = 'token_charge'
      and ledger.created_at >= v_since;

    select
        coalesce(s.cogs_usd_per_million_units, 0.50),
        coalesce(s.myr_per_usd, 4.45)
    into
        v_cogs_usd_per_m,
        v_myr_per_usd
    from public.app_settings as s
    where s.id = 1;

    return jsonb_build_object(
        'window_days', v_days,
        'gross_revenue_myr', coalesce(v_gross_revenue_myr, 0),
        'approved_payments_count', coalesce(v_approved_payments_count, 0),
        'total_units', coalesce(v_total_units, 0),
        'token_charge_count', coalesce(v_token_charge_count, 0),
        'cogs_usd_per_million_units', coalesce(v_cogs_usd_per_m, 0.50),
        'myr_per_usd', coalesce(v_myr_per_usd, 4.45)
    );
end;
$$;

revoke all on function public.admin_financial_kpis(integer) from public, anon, authenticated;
grant execute on function public.admin_financial_kpis(integer) to service_role;
