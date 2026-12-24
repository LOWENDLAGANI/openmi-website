create or replace function public.admin_top_token_users(
    p_from timestamptz default null,
    p_to timestamptz default null
)
returns table (
    user_id uuid,
    token_units bigint,
    turns bigint
)
language sql
security definer
set search_path = public
as $$
    select
        ledger.user_id,
        sum(abs(ledger.unit_delta))::bigint as token_units,
        count(*)::bigint as turns
    from public.credit_ledger as ledger
    where ledger.kind = 'token_charge'
      and (p_from is null or ledger.created_at >= p_from)
      and (p_to is null or ledger.created_at < p_to)
    group by ledger.user_id
    order by token_units desc, ledger.user_id
    limit 10;
$$;

revoke all on function public.admin_top_token_users(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.admin_top_token_users(timestamptz, timestamptz) to service_role;
