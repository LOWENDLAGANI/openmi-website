-- Expanded Openmi multi-platform analytics & trackers schema + Admin Control aggregation RPC.
-- Backwards-compatible with existing `public.analytics_events` rows.

alter table public.analytics_events
  add column if not exists visitor_id text,
  add column if not exists platform text,
  add column if not exists os text,
  add column if not exists device_type text,
  add column if not exists browser text,
  add column if not exists app_version text,
  add column if not exists arch text,
  add column if not exists country text,
  add column if not exists region text,
  add column if not exists referrer_host text,
  add column if not exists utm_source text,
  add column if not exists utm_medium text,
  add column if not exists utm_campaign text,
  add column if not exists user_id uuid,
  add column if not exists plan_tier text,
  add column if not exists model_id text,
  add column if not exists model_tier text,
  add column if not exists feature text;

create index if not exists idx_analytics_events_event_created
  on public.analytics_events (event, created_at desc);

create index if not exists idx_analytics_events_country_created
  on public.analytics_events (country, created_at desc)
  where country is not null;

create index if not exists idx_analytics_events_platform_created
  on public.analytics_events (platform, created_at desc)
  where platform is not null;

create index if not exists idx_analytics_events_user_created
  on public.analytics_events (user_id, created_at desc)
  where user_id is not null;

create index if not exists idx_analytics_events_visitor_created
  on public.analytics_events (visitor_id, created_at desc)
  where visitor_id is not null;

create index if not exists idx_analytics_events_model_created
  on public.analytics_events (model_id, created_at desc)
  where model_id is not null;

-- Allow Rune Desktop in error_reports as well.
do $$
declare
  constraint_name text;
begin
  select c.conname
    into constraint_name
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
   where n.nspname = 'public'
     and t.relname = 'error_reports'
     and c.contype = 'c'
     and pg_get_constraintdef(c.oid) ilike '%platform%';

  if constraint_name is not null then
    execute format('alter table public.error_reports drop constraint %I', constraint_name);
  end if;

  alter table public.error_reports
    add constraint error_reports_platform_check
    check (platform in ('website', 'cli', 'android', 'desktop'));
exception
  when duplicate_object then null;
end $$;

-- Unified single-round-trip Admin Control analytics aggregation RPC.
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
  v_result jsonb;
begin
  if v_platform = 'all' then v_platform := null; end if;
  if v_tier = 'all' then v_tier := null; end if;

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
      nullif(lower(trim(coalesce(e.feature, e.props->>'feature', ''))), '') as feature,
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
  models as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        model_id,
        model_tier,
        count(*) as uses,
        count(distinct actor_key) as actors,
        count(distinct user_id) filter (where user_id is not null and effective_tier in ('paid', 'ultra')) as paid_users,
        count(distinct user_id) filter (where user_id is not null and effective_tier = 'free') as free_users
      from windowed
      where model_id is not null
      group by model_id, model_tier
      order by uses desc, actors desc
      limit 25
    ) t
  ),
  model_tiers as (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) as val
    from (
      select
        model_tier,
        count(*) as uses,
        count(distinct actor_key) as actors
      from windowed
      where model_id is not null
      group by model_tier
      order by uses desc
    ) t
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
      group by feature, platform
      order by uses desc, actors desc
      limit 20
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
