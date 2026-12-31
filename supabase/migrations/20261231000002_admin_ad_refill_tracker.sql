-- Admin tracker for ad-supported free token refills.
create or replace function public.admin_ad_refill_tracker(p_days integer default 30)
returns jsonb
language sql
security definer
set search_path = public
as $$
    with params as (
        select greatest(1, least(coalesce(p_days, 30), 365)) as days
    ),
    scoped as (
        select c.* from public.ad_refill_claims c, params p
        where c.claimed_at >= (date_trunc('day', now() at time zone 'utc') - make_interval(days => p.days - 1)) at time zone 'utc'
    ),
    totals as (
        select
            count(*)::bigint as claims_all,
            coalesce(sum(tokens_granted), 0)::bigint as tokens_all,
            count(distinct user_id)::bigint as users_all,
            count(*) filter (where claimed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc')::bigint as claims_today,
            coalesce(sum(tokens_granted) filter (where claimed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), 0)::bigint as tokens_today,
            count(distinct user_id) filter (where claimed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc')::bigint as users_today
        from public.ad_refill_claims
    ),
    daily as (
        select
            (claimed_at at time zone 'utc')::date as day,
            count(*)::bigint as claims,
            sum(tokens_granted)::bigint as tokens,
            count(distinct user_id)::bigint as users
        from scoped
        group by 1
    ),
    by_platform as (
        select platform, count(*)::bigint as claims, sum(tokens_granted)::bigint as tokens
        from scoped group by platform
    ),
    top_users as (
        select
            s.user_id,
            u.email,
            count(*)::bigint as claims,
            sum(s.tokens_granted)::bigint as tokens,
            max(s.claimed_at) as last_claim,
            count(distinct s.ip_hash)::bigint as distinct_ips
        from scoped s
        left join auth.users u on u.id = s.user_id
        group by s.user_id, u.email
        order by tokens desc, claims desc
        limit 25
    ),
    shared_ips as (
        select
            left(ip_hash, 10) as ip_ref,
            count(distinct user_id)::bigint as users,
            count(*)::bigint as claims,
            sum(tokens_granted)::bigint as tokens
        from scoped
        where ip_hash is not null
        group by ip_hash
        having count(distinct user_id) > 1
        order by users desc, claims desc
        limit 15
    ),
    recent as (
        select
            s.id, s.user_id, u.email, s.tokens_granted, s.platform,
            left(s.ip_hash, 10) as ip_ref, s.claimed_at
        from scoped s
        left join auth.users u on u.id = s.user_id
        order by s.claimed_at desc
        limit 100
    )
    select jsonb_build_object(
        'days', (select days from params),
        'totals', (select to_jsonb(t) from totals t),
        'daily', coalesce((select jsonb_agg(to_jsonb(d) order by d.day desc) from daily d), '[]'::jsonb),
        'platforms', coalesce((select jsonb_agg(to_jsonb(p)) from by_platform p), '[]'::jsonb),
        'top_users', coalesce((select jsonb_agg(to_jsonb(t) order by t.tokens desc) from top_users t), '[]'::jsonb),
        'shared_ips', coalesce((select jsonb_agg(to_jsonb(i)) from shared_ips i), '[]'::jsonb),
        'recent', coalesce((select jsonb_agg(to_jsonb(r) order by r.claimed_at desc) from recent r), '[]'::jsonb)
    );
$$;

revoke all on function public.admin_ad_refill_tracker(integer) from public, anon, authenticated;
grant execute on function public.admin_ad_refill_tracker(integer) to service_role;
