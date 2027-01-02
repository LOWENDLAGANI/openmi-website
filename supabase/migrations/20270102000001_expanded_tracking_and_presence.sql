-- Expanded Openmi multi-platform tracking:
-- 1. Dedicated `public.active_presence` table for lightweight live/currently-active-user heartbeats
--    (upserted in place so `public.analytics_events` stays lean).
-- 2. Structured Model vs BYOK, provider, session duration, turn outcome, and token/step columns
--    on `public.analytics_events` (100% backwards-compatible).
-- 3. `public.admin_live_presence(...)` RPC for real-time active users, active AI streams, and
--    platform / Cloud-vs-BYOK breakdown.
-- 4. Upgraded `public.admin_analytics_summary(...)` RPC with Models vs BYOK user segmentation
--    (Cloud-only vs BYOK-only vs Hybrid), BYOK provider & configured-vs-active breakdown,
--    turn outcomes, session engagement, D1/D7/D30 retention cohorts, and monetization/friction funnels.

create table if not exists public.active_presence (
  presence_key text primary key,
  actor_key text not null,
  session_id text,
  visitor_id text,
  user_id uuid,
  platform text not null default 'web',
  os text not null default 'unknown',
  device_type text not null default 'unknown',
  app_version text,
  country text not null default 'XX',
  plan_tier text not null default 'anon',
  active_source text not null default 'idle',
  active_model_id text,
  active_byok_provider text,
  is_streaming boolean not null default false,
  current_view text,
  last_seen_at timestamptz not null default now(),
  started_at timestamptz not null default now()
);

create index if not exists idx_active_presence_last_seen
  on public.active_presence (last_seen_at desc);

create index if not exists idx_active_presence_platform_seen
  on public.active_presence (platform, last_seen_at desc);

create index if not exists idx_active_presence_actor_seen
  on public.active_presence (actor_key, last_seen_at desc);

create index if not exists idx_active_presence_user
  on public.active_presence (user_id)
  where user_id is not null;

alter table public.active_presence enable row level security;

revoke all on table public.active_presence from public, anon, authenticated;
grant select, insert, update, delete on table public.active_presence to service_role;

-- Structured Model vs BYOK, engagement, and friction columns on analytics_events.
alter table public.analytics_events
  add column if not exists model_source text,
  add column if not exists byok_provider text,
  add column if not exists duration_ms integer,
  add column if not exists outcome text,
  add column if not exists tokens_total integer,
  add column if not exists steps_count integer;

create index if not exists idx_analytics_events_model_source_created
  on public.analytics_events (model_source, created_at desc)
  where model_source is not null;

create index if not exists idx_analytics_events_byok_provider_created
  on public.analytics_events (byok_provider, created_at desc)
  where byok_provider is not null;

create index if not exists idx_analytics_events_outcome_created
  on public.analytics_events (outcome, created_at desc)
  where outcome is not null;

-- Real-time currently active users & active AI streams RPC.
create or replace function public.admin_live_presence(
  p_window_secs int default 180,
  p_platform text default null,
  p_tier text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window int := greatest(30, least(coalesce(p_window_secs, 180), 3600));
  v_now timestamptz := now();
  v_since timestamptz := v_now - make_interval(secs => v_window);
  v_since_15m timestamptz := v_now - interval '15 minutes';
  v_platform text := nullif(lower(trim(coalesce(p_platform, ''))), '');
  v_tier text := nullif(lower(trim(coalesce(p_tier, ''))), '');
  v_result jsonb;
begin
  if v_platform = 'all' then v_platform := null; end if;
  if v_tier = 'all' then v_tier := null; end if;

  -- Keep presence table compact by pruning stale entries older than 24h.
  delete from public.active_presence
  where last_seen_at < v_now - interval '24 hours';

  with live_15m as (
    select
      p.presence_key,
      p.actor_key,
      p.user_id,
      coalesce(nullif(lower(p.platform), ''), 'web') as platform,
      upper(coalesce(nullif(trim(p.country), ''), 'XX')) as country,
      case
        when p.user_id is null then 'anon'
        when (uc.ultra_until is not null and uc.ultra_until > v_now) or lower(coalesce(p.plan_tier, '')) = 'ultra' then 'ultra'
        when (uc.paid_until is not null and uc.paid_until > v_now) or lower(coalesce(p.plan_tier, '')) = 'paid' then 'paid'
        else 'free'
      end as effective_tier,
      coalesce(nullif(lower(p.active_source), ''), 'idle') as active_source,
      nullif(trim(coalesce(p.active_model_id, '')), '') as active_model_id,
      nullif(lower(trim(coalesce(p.active_byok_provider, ''))), '') as active_byok_provider,
      (p.is_streaming and p.last_seen_at >= v_since) as is_streaming_now,
      p.last_seen_at
    from public.active_presence p
    left join public.user_credits uc on uc.user_id = p.user_id
    where p.last_seen_at >= least(v_since, v_since_15m)
  ),
  scoped_15m as (
    select *
    from live_15m
    where (v_platform is null or platform = v_platform)
      and (
        v_tier is null
        or (v_tier = 'paid' and effective_tier in ('paid', 'ultra'))
        or effective_tier = v_tier
      )
  ),
  active_now as (
    select *
    from scoped_15m
    where last_seen_at >= v_since
  ),
  by_platform as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        platform,
        count(distinct actor_key) as active_now,
        count(distinct actor_key) filter (where is_streaming_now) as streaming_now,
        count(distinct actor_key) filter (where effective_tier in ('paid', 'ultra')) as paid_now,
        count(distinct actor_key) filter (where effective_tier = 'free') as free_now,
        count(distinct actor_key) filter (where effective_tier = 'anon') as anon_now
      from active_now
      group by platform
      order by active_now desc, platform asc
    ) t
  ),
  by_source as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        active_source as source,
        count(distinct actor_key) as active_now,
        count(distinct actor_key) filter (where is_streaming_now) as streaming_now
      from active_now
      group by active_source
      order by active_now desc
    ) t
  ),
  top_models as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        active_model_id as model_id,
        active_source as source,
        active_byok_provider as byok_provider,
        count(distinct actor_key) as active_now,
        count(distinct actor_key) filter (where is_streaming_now) as streaming_now
      from active_now
      where active_model_id is not null
      group by active_model_id, active_source, active_byok_provider
      order by active_now desc, streaming_now desc
      limit 10
    ) t
  ),
  top_countries as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        country,
        count(distinct actor_key) as active_now
      from active_now
      group by country
      order by active_now desc
      limit 10
    ) t
  )
  select jsonb_build_object(
    'window_secs', v_window,
    'as_of', v_now,
    'active_now', (select count(distinct actor_key) from active_now),
    'active_15m', (select count(distinct actor_key) from scoped_15m where last_seen_at >= v_since_15m),
    'streaming_now', (select count(distinct actor_key) from active_now where is_streaming_now),
    'signed_in_now', (select count(distinct user_id) from active_now where user_id is not null),
    'paid_now', (select count(distinct actor_key) from active_now where effective_tier = 'paid'),
    'ultra_now', (select count(distinct actor_key) from active_now where effective_tier = 'ultra'),
    'free_now', (select count(distinct actor_key) from active_now where effective_tier = 'free'),
    'anon_now', (select count(distinct actor_key) from active_now where effective_tier = 'anon'),
    'by_platform', (select val from by_platform),
    'by_source', (select val from by_source),
    'top_active_models', (select val from top_models),
    'top_countries_now', (select val from top_countries)
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.admin_live_presence(int, text, text) from public, anon, authenticated;
grant execute on function public.admin_live_presence(int, text, text) to service_role;

-- Upgraded unified Admin Control analytics aggregation RPC.
create or replace function public.admin_analytics_summary(
  p_days int default 30,
  p_platform text default null,
  p_tier text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days int := greatest(1, least(coalesce(p_days, 30), 365));
  v_now timestamptz := now();
  v_since timestamptz := v_now - make_interval(days => v_days);
  v_platform text := nullif(lower(trim(coalesce(p_platform, ''))), '');
  v_tier text := nullif(lower(trim(coalesce(p_tier, ''))), '');
  v_live jsonb;
  v_result jsonb;
begin
  if v_platform = 'all' then v_platform := null; end if;
  if v_tier = 'all' then v_tier := null; end if;

  v_live := public.admin_live_presence(180, v_platform, v_tier);

  with enriched as (
    select
      e.id,
      e.event,
      coalesce(nullif(e.path, ''), '/') as path,
      e.created_at,
      coalesce(
        nullif(lower(e.platform), ''),
        nullif(lower(e.props->>'platform'), ''),
        'web'
      ) as platform,
      coalesce(
        nullif(lower(e.os), ''),
        nullif(lower(e.props->>'os'), ''),
        'unknown'
      ) as os,
      coalesce(
        nullif(lower(e.device_type), ''),
        nullif(lower(e.props->>'device_type'), ''),
        'unknown'
      ) as device_type,
      coalesce(
        nullif(lower(e.browser), ''),
        nullif(lower(e.props->>'browser'), ''),
        'unknown'
      ) as browser,
      nullif(trim(coalesce(e.app_version, e.props->>'app_version', '')), '') as app_version,
      nullif(lower(trim(coalesce(e.arch, e.props->>'arch', ''))), '') as arch,
      upper(coalesce(nullif(trim(e.country), ''), nullif(trim(e.props->>'country'), ''), 'XX')) as country,
      coalesce(nullif(trim(e.referrer_host), ''), 'direct') as referrer_host,
      nullif(lower(trim(coalesce(e.utm_source, e.props->>'utm_source', ''))), '') as utm_source,
      nullif(lower(trim(coalesce(e.utm_medium, e.props->>'utm_medium', ''))), '') as utm_medium,
      nullif(lower(trim(coalesce(e.utm_campaign, e.props->>'utm_campaign', ''))), '') as utm_campaign,
      e.user_id,
      coalesce(
        nullif(e.visitor_id, ''),
        nullif(e.session_id, '')
      ) as visitor_key,
      nullif(e.session_id, '') as session_key,
      coalesce(
        case when e.user_id is not null then 'u:' || e.user_id::text end,
        case when nullif(e.visitor_id, '') is not null then 'v:' || e.visitor_id end,
        case when nullif(e.session_id, '') is not null then 's:' || e.session_id end,
        'e:' || e.id::text
      ) as actor_key,
      case
        when e.user_id is null then 'anon'
        when (uc.ultra_until is not null and uc.ultra_until > v_now) or lower(coalesce(e.plan_tier, '')) = 'ultra' then 'ultra'
        when (uc.paid_until is not null and uc.paid_until > v_now) or lower(coalesce(e.plan_tier, '')) = 'paid' then 'paid'
        else 'free'
      end as effective_tier,
      nullif(trim(coalesce(e.model_id, e.props->>'model_id', e.props->>'model', '')), '') as model_id,
      coalesce(
        nullif(lower(trim(coalesce(e.model_tier, e.props->>'model_tier', ''))), ''),
        'unknown'
      ) as model_tier,
      coalesce(
        nullif(lower(trim(coalesce(e.model_source, e.props->>'model_source', ''))), ''),
        case
          when lower(coalesce(e.model_tier, e.props->>'model_tier', '')) = 'byok' then 'byok'
          when lower(coalesce(e.model_tier, e.props->>'model_tier', '')) = 'free_api' then 'free_api'
          when lower(coalesce(e.model_tier, e.props->>'model_tier', '')) = 'local' then 'local'
          when lower(coalesce(e.model_tier, e.props->>'model_tier', '')) in ('free_pool', 'paid', 'ultra') then 'cloud'
          when nullif(trim(coalesce(e.model_id, e.props->>'model_id', e.props->>'model', '')), '') is not null then 'unknown'
          else null
        end
      ) as model_source,
      nullif(lower(trim(coalesce(e.byok_provider, e.props->>'byok_provider', e.props->>'provider_name', ''))), '') as byok_provider,
      nullif(lower(trim(coalesce(e.feature, e.props->>'feature', ''))), '') as feature,
      nullif(lower(trim(coalesce(e.outcome, e.props->>'outcome', ''))), '') as outcome,
      coalesce(
        e.duration_ms,
        case when (e.props->>'duration_ms') ~ '^\d+$' then least((e.props->>'duration_ms')::bigint, 86400000)::int else null end
      ) as duration_ms,
      coalesce(
        e.tokens_total,
        case when (e.props->>'tokens_total') ~ '^\d+$' then least((e.props->>'tokens_total')::bigint, 50000000)::int else null end
      ) as tokens_total,
      coalesce(
        e.steps_count,
        case when (e.props->>'steps_count') ~ '^\d+$' then least((e.props->>'steps_count')::bigint, 10000)::int else null end
      ) as steps_count,
      e.props
    from public.analytics_events e
    left join public.user_credits uc on uc.user_id = e.user_id
    where e.created_at >= least(v_since, v_now - interval '30 days')
  ),
  scoped_30d as (
    select *
    from enriched
    where (v_platform is null or platform = v_platform)
      and (
        v_tier is null
        or (v_tier = 'paid' and effective_tier in ('paid', 'ultra'))
        or effective_tier = v_tier
      )
  ),
  windowed as (
    select *
    from scoped_30d
    where created_at >= v_since
  ),
  prior_actors as (
    select distinct
      coalesce(
        case when e.user_id is not null then 'u:' || e.user_id::text end,
        case when nullif(e.visitor_id, '') is not null then 'v:' || e.visitor_id end,
        case when nullif(e.session_id, '') is not null then 's:' || e.session_id end
      ) as actor_key
    from public.analytics_events e
    where e.created_at < v_since
      and e.created_at >= v_since - interval '90 days'
  ),
  actor_activity as (
    select
      w.actor_key,
      count(distinct date_trunc('day', w.created_at at time zone 'UTC')) as active_days,
      exists(select 1 from prior_actors pa where pa.actor_key = w.actor_key) as seen_before
    from windowed w
    group by w.actor_key
  ),
  overview as (
    select jsonb_build_object(
      'days', v_days,
      'since', v_since,
      'until', v_now,
      'total_events', (select count(*) from windowed),
      'unique_actors', (select count(distinct actor_key) from windowed),
      'unique_sessions', (select count(distinct coalesce(session_key, actor_key)) from windowed),
      'identified_users', (select count(distinct user_id) from windowed where user_id is not null),
      'paid_users', (select count(distinct user_id) from windowed where user_id is not null and effective_tier in ('paid', 'ultra')),
      'free_users', (select count(distinct user_id) from windowed where user_id is not null and effective_tier = 'free'),
      'anon_actors', (select count(distinct actor_key) from windowed where user_id is null),
      'returning_actors', (select count(*) from actor_activity where seen_before or active_days >= 2),
      'new_actors', (select count(*) from actor_activity where not seen_before and active_days < 2),
      'dau', (select count(distinct actor_key) from scoped_30d where created_at >= v_now - interval '24 hours'),
      'wau', (select count(distinct actor_key) from scoped_30d where created_at >= v_now - interval '7 days'),
      'mau', (select count(distinct actor_key) from scoped_30d where created_at >= v_now - interval '30 days'),
      'error_reports', (
        select count(*)
        from public.error_reports er
        where er.created_at >= v_since
          and (
            v_platform is null
            or (v_platform = 'web' and er.platform = 'website')
            or er.platform = v_platform
          )
      )
    ) as val
  ),
  daily_series as (
    select generate_series(
      date_trunc('day', v_since at time zone 'UTC'),
      date_trunc('day', v_now at time zone 'UTC'),
      interval '1 day'
    )::date as day
  ),
  daily_agg as (
    select
      (created_at at time zone 'UTC')::date as day,
      count(*) as events,
      count(distinct actor_key) as actors,
      count(distinct user_id) filter (where user_id is not null and effective_tier in ('paid', 'ultra')) as paid_users,
      count(distinct user_id) filter (where user_id is not null and effective_tier = 'free') as free_users
    from windowed
    group by 1
  ),
  daily_trend as (
    select coalesce(jsonb_agg(jsonb_build_object(
      'day', to_char(ds.day, 'YYYY-MM-DD'),
      'events', coalesce(da.events, 0),
      'actors', coalesce(da.actors, 0),
      'paid_users', coalesce(da.paid_users, 0),
      'free_users', coalesce(da.free_users, 0)
    ) order by ds.day), '[]'::jsonb) as val
    from daily_series ds
    left join daily_agg da on da.day = ds.day
  ),
  hours_series as (
    select generate_series(0, 23) as hour_utc
  ),
  hours_agg as (
    select
      extract(hour from created_at at time zone 'UTC')::int as hour_utc,
      count(*) as events,
      count(distinct actor_key) as actors
    from windowed
    group by 1
  ),
  peak_hours as (
    select coalesce(jsonb_agg(jsonb_build_object(
      'hour_utc', hs.hour_utc,
      'events', coalesce(ha.events, 0),
      'actors', coalesce(ha.actors, 0)
    ) order by hs.hour_utc), '[]'::jsonb) as val
    from hours_series hs
    left join hours_agg ha on ha.hour_utc = hs.hour_utc
  ),
  platforms as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        platform,
        count(*) as events,
        count(distinct actor_key) as actors,
        count(distinct user_id) filter (where user_id is not null) as users,
        count(distinct user_id) filter (where user_id is not null and effective_tier in ('paid', 'ultra')) as paid_users,
        count(distinct user_id) filter (where user_id is not null and effective_tier = 'free') as free_users
      from windowed
      group by platform
      order by actors desc, events desc
      limit 15
    ) t
  ),
  operating_systems as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        os,
        device_type,
        count(*) as events,
        count(distinct actor_key) as actors
      from windowed
      group by os, device_type
      order by actors desc, events desc
      limit 15
    ) t
  ),
  browsers as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        browser,
        count(*) as events,
        count(distinct actor_key) as actors
      from windowed
      where platform = 'web' or browser <> 'unknown'
      group by browser
      order by actors desc, events desc
      limit 12
    ) t
  ),
  countries as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        country,
        count(*) as events,
        count(distinct actor_key) as actors,
        count(distinct user_id) filter (where user_id is not null) as users,
        count(distinct user_id) filter (where user_id is not null and effective_tier in ('paid', 'ultra')) as paid_users,
        count(distinct user_id) filter (where user_id is not null and effective_tier = 'free') as free_users
      from windowed
      group by country
      order by actors desc, events desc
      limit 25
    ) t
  ),
  downloads_by_platform as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        coalesce(nullif(lower(props->>'target_platform'), ''), nullif(lower(props->>'platform'), ''), 'unknown') as target,
        count(*) as clicks,
        count(distinct actor_key) as actors
      from windowed
      where event = 'download_click'
      group by 1
      order by clicks desc
      limit 10
    ) t
  ),
  funnel as (
    select jsonb_build_object(
      'page_view', (select count(distinct actor_key) from windowed where event = 'page_view'),
      'app_open', (select count(distinct actor_key) from windowed where event = 'app_open'),
      'download_click', (select count(distinct actor_key) from windowed where event = 'download_click'),
      'signup_start', (select count(distinct actor_key) from windowed where event = 'signup_start'),
      'signup_done', (select count(distinct actor_key) from windowed where event = 'signup_done'),
      'first_message_sent', (select count(distinct actor_key) from windowed where event = 'first_message_sent'),
      'checkout_click', (select count(distinct actor_key) from windowed where event = 'checkout_click'),
      'payment_done', (select count(distinct actor_key) from windowed where event = 'payment_done'),
      'downloads_by_platform', (select val from downloads_by_platform)
    ) as val
  ),
  app_versions as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        platform,
        app_version,
        coalesce(arch, '—') as arch,
        count(*) as events,
        count(distinct actor_key) as actors,
        count(distinct user_id) filter (where user_id is not null) as users,
        max(created_at) as last_seen
      from windowed
      where app_version is not null
      group by platform, app_version, arch
      order by actors desc, last_seen desc
      limit 25
    ) t
  ),
  model_events as (
    select *
    from windowed
    where event = 'model_used'
      and model_id is not null
  ),
  models as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        model_id,
        model_tier,
        coalesce(model_source, 'unknown') as model_source,
        byok_provider,
        count(*) as uses,
        count(distinct actor_key) as actors,
        count(distinct user_id) filter (where user_id is not null and effective_tier in ('paid', 'ultra')) as paid_users,
        count(distinct user_id) filter (where user_id is not null and effective_tier = 'free') as free_users
      from model_events
      group by model_id, model_tier, model_source, byok_provider
      order by uses desc, actors desc
      limit 30
    ) t
  ),
  model_tiers as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        model_tier,
        count(*) as uses,
        count(distinct actor_key) as actors
      from model_events
      group by model_tier
      order by uses desc
    ) t
  ),
  actor_model_modes as (
    select
      actor_key,
      bool_or(model_source = 'cloud') as used_cloud,
      bool_or(model_source in ('byok', 'free_api', 'local')) as used_byok
    from model_events
    group by actor_key
  ),
  platform_actor_modes as (
    select
      platform,
      actor_key,
      bool_or(model_source = 'cloud') as used_cloud,
      bool_or(model_source in ('byok', 'free_api', 'local')) as used_byok
    from model_events
    group by platform, actor_key
  ),
  models_vs_byok_by_platform as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        me.platform,
        count(*) filter (where me.model_source = 'cloud') as cloud_uses,
        count(*) filter (where me.model_source = 'byok') as byok_uses,
        count(*) filter (where me.model_source = 'free_api') as free_api_uses,
        count(*) filter (where me.model_source = 'local') as local_uses,
        coalesce((select count(*) from platform_actor_modes pam where pam.platform = me.platform and pam.used_cloud and not pam.used_byok), 0) as cloud_only_actors,
        coalesce((select count(*) from platform_actor_modes pam where pam.platform = me.platform and pam.used_byok and not pam.used_cloud), 0) as byok_only_actors,
        coalesce((select count(*) from platform_actor_modes pam where pam.platform = me.platform and pam.used_cloud and pam.used_byok), 0) as hybrid_actors
      from model_events me
      group by me.platform
      order by count(*) desc
    ) t
  ),
  byok_providers as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        coalesce(byok_provider, 'custom') as provider,
        coalesce(model_source, 'byok') as source,
        count(*) as uses,
        count(distinct actor_key) as actors,
        count(distinct user_id) filter (where user_id is not null and effective_tier in ('paid', 'ultra')) as paid_users,
        count(distinct user_id) filter (where user_id is not null and effective_tier = 'free') as free_users
      from model_events
      where model_source in ('byok', 'free_api', 'local')
      group by coalesce(byok_provider, 'custom'), coalesce(model_source, 'byok')
      order by uses desc, actors desc
      limit 20
    ) t
  ),
  configured_by_preset as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        coalesce(nullif(lower(trim(preset)), ''), 'custom') as preset,
        coalesce(is_free_api, false) as is_free_api,
        count(distinct user_id) as users,
        count(*) as configs
      from public.user_providers
      group by 1, 2
      order by users desc, configs desc
      limit 15
    ) t
  ),
  configured_vs_active as (
    select jsonb_build_object(
      'configured_users', (select count(distinct user_id) from public.user_providers),
      'configured_byok_users', (select count(distinct user_id) from public.user_providers where coalesce(is_free_api, false) = false),
      'configured_free_api_users', (select count(distinct user_id) from public.user_providers where coalesce(is_free_api, false) = true),
      'total_saved_providers', (select count(*) from public.user_providers),
      'active_byok_users_in_window', (select count(distinct user_id) from model_events where user_id is not null and model_source in ('byok', 'free_api', 'local')),
      'active_byok_actors_in_window', (select count(distinct actor_key) from model_events where model_source in ('byok', 'free_api', 'local')),
      'configured_events_in_window', (select count(*) from windowed where event = 'byok_configured'),
      'configured_by_preset', (select val from configured_by_preset)
    ) as val
  ),
  turn_outcomes as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        coalesce(outcome, 'unknown') as outcome,
        coalesce(model_source, 'unknown') as model_source,
        count(*) as turns,
        count(distinct actor_key) as actors,
        round(avg(duration_ms) filter (where duration_ms is not null and duration_ms > 0))::int as avg_duration_ms,
        round(avg(steps_count) filter (where steps_count is not null and steps_count > 0), 1) as avg_steps,
        coalesce(sum(tokens_total) filter (where tokens_total is not null and tokens_total > 0), 0) as total_tokens
      from windowed
      where event = 'turn_completed'
      group by coalesce(outcome, 'unknown'), coalesce(model_source, 'unknown')
      order by turns desc
      limit 20
    ) t
  ),
  models_vs_byok as (
    select jsonb_build_object(
      'user_segments', jsonb_build_object(
        'cloud_only', (select count(*) from actor_model_modes where used_cloud and not used_byok),
        'byok_only', (select count(*) from actor_model_modes where used_byok and not used_cloud),
        'hybrid', (select count(*) from actor_model_modes where used_cloud and used_byok),
        'total_model_actors', (select count(*) from actor_model_modes),
        'cloud_requests', (select count(*) from model_events where model_source = 'cloud'),
        'byok_requests', (select count(*) from model_events where model_source = 'byok'),
        'free_api_requests', (select count(*) from model_events where model_source = 'free_api'),
        'local_requests', (select count(*) from model_events where model_source = 'local'),
        'unknown_requests', (select count(*) from model_events where model_source is null or model_source = 'unknown')
      ),
      'by_platform', (select val from models_vs_byok_by_platform),
      'byok_providers', (select val from byok_providers),
      'configured_vs_active', (select val from configured_vs_active),
      'turn_outcomes', (select val from turn_outcomes)
    ) as val
  ),
  session_ends as (
    select
      duration_ms,
      steps_count as messages_sent,
      actor_key
    from windowed
    where event = 'session_end'
      and duration_ms is not null
      and duration_ms between 1000 and 43200000
  ),
  cohort_events as (
    select
      coalesce(
        case when e.user_id is not null then 'u:' || e.user_id::text end,
        case when nullif(e.visitor_id, '') is not null then 'v:' || e.visitor_id end,
        case when nullif(e.session_id, '') is not null then 's:' || e.session_id end
      ) as actor_key,
      (e.created_at at time zone 'UTC')::date as day
    from public.analytics_events e
    where e.created_at >= v_now - interval '90 days'
      and (
        v_platform is null
        or coalesce(nullif(lower(e.platform), ''), nullif(lower(e.props->>'platform'), ''), 'web') = v_platform
      )
      and (e.user_id is not null or nullif(e.visitor_id, '') is not null)
  ),
  actor_span as (
    select
      actor_key,
      min(day) as first_day,
      max(day) as last_day
    from cohort_events
    where actor_key is not null
    group by actor_key
  ),
  retention_cohorts as (
    select jsonb_build_object(
      'd1_eligible', count(*) filter (where first_day <= (v_now at time zone 'UTC')::date - 1 and first_day >= (v_now at time zone 'UTC')::date - 30),
      'd1_retained', count(*) filter (where first_day <= (v_now at time zone 'UTC')::date - 1 and first_day >= (v_now at time zone 'UTC')::date - 30 and last_day >= first_day + 1),
      'd7_eligible', count(*) filter (where first_day <= (v_now at time zone 'UTC')::date - 7 and first_day >= (v_now at time zone 'UTC')::date - 60),
      'd7_retained', count(*) filter (where first_day <= (v_now at time zone 'UTC')::date - 7 and first_day >= (v_now at time zone 'UTC')::date - 60 and last_day >= first_day + 7),
      'd30_eligible', count(*) filter (where first_day <= (v_now at time zone 'UTC')::date - 30 and first_day >= (v_now at time zone 'UTC')::date - 90),
      'd30_retained', count(*) filter (where first_day <= (v_now at time zone 'UTC')::date - 30 and first_day >= (v_now at time zone 'UTC')::date - 90 and last_day >= first_day + 30)
    ) as val
    from actor_span
  ),
  engagement as (
    select jsonb_build_object(
      'sessions_measured', (select count(*) from session_ends),
      'avg_session_sec', (select coalesce(round(avg(duration_ms) / 1000.0)::int, 0) from session_ends),
      'median_session_sec', (select coalesce(round((percentile_cont(0.5) within group (order by duration_ms)) / 1000.0)::int, 0) from session_ends),
      'avg_messages_per_session', (select coalesce(round(avg(messages_sent) filter (where messages_sent is not null and messages_sent >= 0), 1), 0) from session_ends),
      'avg_models_per_active_actor', (
        select coalesce(
          round(
            (select count(*)::numeric from model_events)
            / nullif((select count(distinct actor_key) from model_events), 0),
            1
          ),
          0
        )
      ),
      'retention', (select val from retention_cohorts)
    ) as val
  ),
  quota_hits as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        coalesce(outcome, 'quota_exhausted') as reason,
        platform,
        count(*) as hits,
        count(distinct actor_key) as actors
      from windowed
      where event = 'quota_hit'
      group by coalesce(outcome, 'quota_exhausted'), platform
      order by hits desc
      limit 15
    ) t
  ),
  quota_actions as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        coalesce(feature, outcome, 'unknown') as action,
        platform,
        count(*) as clicks,
        count(distinct actor_key) as actors
      from windowed
      where event = 'quota_action'
      group by coalesce(feature, outcome, 'unknown'), platform
      order by clicks desc
      limit 15
    ) t
  ),
  onboarding_steps as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        coalesce(feature, outcome, 'step') as step,
        platform,
        count(*) as events,
        count(distinct actor_key) as actors
      from windowed
      where event = 'onboarding_step'
      group by coalesce(feature, outcome, 'step'), platform
      order by actors desc, events desc
      limit 15
    ) t
  ),
  auth_methods as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        event,
        coalesce(nullif(lower(trim(coalesce(props->>'method', props->>'provider', ''))), ''), 'unknown') as method,
        platform,
        count(*) as events,
        count(distinct actor_key) as actors
      from windowed
      where event in ('signup_start', 'signup_done', 'login_done')
      group by event, 2, platform
      order by actors desc, events desc
      limit 20
    ) t
  ),
  friction as (
    select jsonb_build_object(
      'quota_hits', (select val from quota_hits),
      'quota_actions', (select val from quota_actions),
      'refill_funnel', jsonb_build_object(
        'started', (select count(distinct actor_key) from windowed where event = 'refill_started'),
        'done', (select count(distinct actor_key) from windowed where event = 'refill_done'),
        'blocked', (select count(distinct actor_key) from windowed where event = 'refill_blocked'),
        'done_events', (select count(*) from windowed where event = 'refill_done'),
        'blocked_events', (select count(*) from windowed where event = 'refill_blocked')
      ),
      'queue_waits', jsonb_build_object(
        'events', (select count(*) from windowed where event = 'queue_wait'),
        'actors', (select count(distinct actor_key) from windowed where event = 'queue_wait'),
        'avg_wait_ms', (select coalesce(round(avg(duration_ms) filter (where duration_ms is not null and duration_ms > 0))::int, 0) from windowed where event = 'queue_wait'),
        'timeouts', (select count(*) from windowed where event = 'queue_wait' and outcome in ('timed_out', 'timeout', 'cancelled'))
      ),
      'onboarding', (select val from onboarding_steps),
      'auth_methods', (select val from auth_methods)
    ) as val
  ),
  top_pages as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        path,
        count(*) as views,
        count(distinct actor_key) as actors
      from windowed
      where event = 'page_view'
      group by path
      order by views desc, actors desc
      limit 20
    ) t
  ),
  traffic_sources as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        coalesce(utm_source, referrer_host) as source,
        coalesce(utm_medium, case when referrer_host in ('direct', 'internal') then referrer_host else 'referral' end) as medium,
        coalesce(utm_campaign, '') as campaign,
        count(*) as events,
        count(distinct actor_key) as actors
      from windowed
      where event = 'page_view'
        and referrer_host <> 'internal'
      group by 1, 2, 3
      order by actors desc, events desc
      limit 20
    ) t
  ),
  features as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        feature,
        platform,
        count(*) as uses,
        count(distinct actor_key) as actors
      from windowed
      where feature is not null
        and event = 'feature_used'
      group by feature, platform
      order by uses desc, actors desc
      limit 25
    ) t
  ),
  platform_sessions as (
    select
      case when platform = 'web' then 'website' else platform end as err_platform,
      count(distinct coalesce(session_key, actor_key)) as sessions
    from windowed
    group by 1
  ),
  error_hotspots as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        er.platform,
        coalesce(nullif(er.app_version, ''), 'unknown') as app_version,
        coalesce(nullif(er.context, ''), 'general') as context,
        count(*) as errors,
        coalesce(ps.sessions, 0) as platform_sessions,
        case
          when coalesce(ps.sessions, 0) > 0
            then round((count(*)::numeric / ps.sessions::numeric) * 1000, 1)
          else null
        end as errors_per_1k_sessions,
        max(er.created_at) as last_seen
      from public.error_reports er
      left join platform_sessions ps on ps.err_platform = er.platform
      where er.created_at >= v_since
        and (
          v_platform is null
          or (v_platform = 'web' and er.platform = 'website')
          or er.platform = v_platform
        )
      group by er.platform, er.app_version, er.context, ps.sessions
      order by errors desc, last_seen desc
      limit 20
    ) t
  )
  select jsonb_build_object(
    'live', v_live,
    'overview', (select val from overview),
    'daily_trend', (select val from daily_trend),
    'peak_hours', (select val from peak_hours),
    'platforms', (select val from platforms),
    'operating_systems', (select val from operating_systems),
    'browsers', (select val from browsers),
    'countries', (select val from countries),
    'funnel', (select val from funnel),
    'app_versions', (select val from app_versions),
    'models', (select val from models),
    'model_tiers', (select val from model_tiers),
    'models_vs_byok', (select val from models_vs_byok),
    'engagement', (select val from engagement),
    'friction', (select val from friction),
    'top_pages', (select val from top_pages),
    'traffic_sources', (select val from traffic_sources),
    'features', (select val from features),
    'error_hotspots', (select val from error_hotspots)
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.admin_analytics_summary(int, text, text) from public, anon, authenticated;
grant execute on function public.admin_analytics_summary(int, text, text) to service_role;
