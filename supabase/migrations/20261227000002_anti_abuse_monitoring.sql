-- Anti-abuse monitoring:
--   1. Lightweight `public.account_signup_fingerprints` table to record hashed
--      device ID, IP, and IP subnet at account creation / first authenticated
--      session time — catching mass account creation even when accounts never
--      attempt to claim free starter tokens.
--   2. Admin RPC `public.admin_abuse_summary(p_days integer)` powering the
--      Admin Panel Anti-Abuse & Multi-Account Monitor.

create extension if not exists pgcrypto with schema extensions;

-- ============================================================================
-- 1. Signup / account fingerprint table (survives account deletion)
-- ============================================================================
create table if not exists public.account_signup_fingerprints (
    id bigserial primary key,
    user_id uuid references auth.users(id) on delete set null,
    email_hash text not null,
    device_id_hash text,
    ip_hash text,
    ip_subnet_hash text,
    platform text not null default 'web',
    auth_provider text not null default 'email',
    country text,
    created_at timestamptz not null default now()
);

create unique index if not exists account_signup_fingerprints_user_uidx
    on public.account_signup_fingerprints (user_id)
    where user_id is not null;

create index if not exists account_signup_fingerprints_device_idx
    on public.account_signup_fingerprints (device_id_hash, created_at desc)
    where device_id_hash is not null;

create index if not exists account_signup_fingerprints_ip_idx
    on public.account_signup_fingerprints (ip_hash, created_at desc)
    where ip_hash is not null;

create index if not exists account_signup_fingerprints_subnet_idx
    on public.account_signup_fingerprints (ip_subnet_hash, created_at desc)
    where ip_subnet_hash is not null;

create index if not exists account_signup_fingerprints_created_idx
    on public.account_signup_fingerprints (created_at desc);

alter table public.account_signup_fingerprints enable row level security;
revoke all on table public.account_signup_fingerprints from public, anon, authenticated;
grant all on table public.account_signup_fingerprints to service_role;
grant usage, select on sequence public.account_signup_fingerprints_id_seq to service_role;

-- ============================================================================
-- 2. Admin RPC: public.admin_abuse_summary(p_days integer default 7)
-- ============================================================================
create or replace function public.admin_abuse_summary(
    p_days integer default 7
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
    v_days integer := greatest(1, least(coalesce(p_days, 7), 90));
    v_now timestamptz := now();
    v_since timestamptz := v_now - make_interval(days => v_days);
    v_since_24h timestamptz := v_now - interval '24 hours';
    v_result jsonb;
begin
    with
    window_users as (
        select
            u.id as user_id,
            u.email,
            u.created_at,
            u.email_confirmed_at,
            coalesce(u.raw_app_meta_data ->> 'provider', 'email') as auth_provider,
            coalesce(nullif(trim(u.raw_user_meta_data ->> 'signup_platform'), ''), 'web') as platform,
            c.starter_quota_status,
            c.starter_quota_denied_reason
        from auth.users u
        left join public.user_credits c on c.user_id = u.id
        where u.created_at >= v_since
    ),
    window_claims as (
        select
            sc.id,
            sc.user_id,
            u.email,
            sc.email_hash,
            sc.oauth_identity_hash,
            sc.device_id_hash,
            sc.ip_hash,
            sc.ip_subnet_hash,
            sc.platform,
            sc.granted_units,
            sc.status,
            sc.denial_reason,
            sc.created_at
        from public.starter_quota_claims sc
        left join auth.users u on u.id = sc.user_id
        where sc.created_at >= v_since
    ),
    window_fingerprints as (
        select
            f.id,
            f.user_id,
            u.email,
            f.email_hash,
            f.device_id_hash,
            f.ip_hash,
            f.ip_subnet_hash,
            f.platform,
            f.auth_provider,
            f.country,
            f.created_at
        from public.account_signup_fingerprints f
        left join auth.users u on u.id = f.user_id
        where f.created_at >= v_since
    ),
    -- Combine signup fingerprints and starter claims so clusters catch both:
    -- (a) users who mass-sign-up without ever clicking Claim Starter Tokens, and
    -- (b) users who attempt to claim starter tokens across multiple accounts.
    combined_events as (
        select
            'signup'::text as source,
            coalesce(user_id::text, 'email:' || email_hash) as account_key,
            email,
            device_id_hash,
            ip_hash,
            ip_subnet_hash,
            platform,
            null::text as claim_status,
            created_at
        from window_fingerprints
        union all
        select
            'claim'::text as source,
            coalesce(user_id::text, 'email:' || email_hash) as account_key,
            email,
            device_id_hash,
            ip_hash,
            ip_subnet_hash,
            platform,
            status as claim_status,
            created_at
        from window_claims
    ),
    device_clusters_all as (
        select
            device_id_hash,
            count(distinct account_key) as account_count,
            count(*) filter (where source = 'signup') as signup_count,
            count(*) filter (where source = 'claim') as claim_attempts,
            count(*) filter (where claim_status = 'granted') as granted_count,
            count(*) filter (where claim_status = 'denied') as denied_count,
            array_agg(distinct platform) filter (where platform is not null) as platforms,
            (array_agg(distinct email) filter (where email is not null))[1:5] as sample_emails,
            min(created_at) as first_seen,
            max(created_at) as last_seen
        from combined_events
        where device_id_hash is not null
        group by device_id_hash
        having count(distinct account_key) >= 2
            or count(*) filter (where claim_status = 'denied') >= 1
    ),
    ip_clusters_all as (
        select
            ip_hash,
            count(distinct account_key) as account_count,
            count(*) filter (where source = 'signup') as signup_count,
            count(*) filter (where source = 'claim') as claim_attempts,
            count(*) filter (where claim_status = 'granted') as granted_count,
            count(*) filter (where claim_status = 'denied') as denied_count,
            array_agg(distinct platform) filter (where platform is not null) as platforms,
            (array_agg(distinct email) filter (where email is not null))[1:5] as sample_emails,
            min(created_at) as first_seen,
            max(created_at) as last_seen
        from combined_events
        where ip_hash is not null
        group by ip_hash
        having count(distinct account_key) >= 2
            or count(*) filter (where claim_status = 'denied') >= 1
    ),
    subnet_clusters_all as (
        select
            ip_subnet_hash,
            count(distinct account_key) as account_count,
            count(*) filter (where source = 'signup') as signup_count,
            count(*) filter (where source = 'claim') as claim_attempts,
            count(*) filter (where claim_status = 'granted') as granted_count,
            count(*) filter (where claim_status = 'denied') as denied_count,
            array_agg(distinct platform) filter (where platform is not null) as platforms,
            (array_agg(distinct email) filter (where email is not null))[1:5] as sample_emails,
            min(created_at) as first_seen,
            max(created_at) as last_seen
        from combined_events
        where ip_subnet_hash is not null
        group by ip_subnet_hash
        having count(distinct account_key) >= 3
            or count(*) filter (where claim_status = 'denied') >= 2
    ),
    -- Time-series velocity: hourly buckets for 24h view, daily buckets for 7d/30d/90d
    series_buckets as (
        select
            case
                when v_days = 1 then date_trunc('hour', gs)
                else date_trunc('day', gs)
            end as bucket
        from generate_series(
            case when v_days = 1 then date_trunc('hour', v_since) else date_trunc('day', v_since) end,
            case when v_days = 1 then date_trunc('hour', v_now) else date_trunc('day', v_now) end,
            case when v_days = 1 then interval '1 hour' else interval '1 day' end
        ) gs
    ),
    signup_by_bucket as (
        select
            case when v_days = 1 then date_trunc('hour', created_at) else date_trunc('day', created_at) end as bucket,
            count(*) as signups
        from window_users
        group by 1
    ),
    claims_by_bucket as (
        select
            case when v_days = 1 then date_trunc('hour', created_at) else date_trunc('day', created_at) end as bucket,
            count(*) filter (where status = 'granted') as granted,
            count(*) filter (where status = 'denied') as denied
        from window_claims
        group by 1
    ),
    velocity as (
        select
            sb.bucket,
            coalesce(su.signups, 0) as signups,
            coalesce(cb.granted, 0) as granted,
            coalesce(cb.denied, 0) as denied
        from series_buckets sb
        left join signup_by_bucket su on su.bucket = sb.bucket
        left join claims_by_bucket cb on cb.bucket = sb.bucket
        order by sb.bucket asc
    ),
    denial_reasons as (
        select
            coalesce(denial_reason, 'unknown') as reason,
            count(*) as total
        from window_claims
        where status = 'denied'
        group by 1
        order by total desc
    ),
    recent_denied as (
        select
            id,
            user_id,
            email,
            coalesce(denial_reason, 'unknown') as denial_reason,
            platform,
            left(device_id_hash, 12) as device_hash_short,
            left(ip_hash, 12) as ip_hash_short,
            left(ip_subnet_hash, 12) as subnet_hash_short,
            created_at
        from window_claims
        where status = 'denied'
        order by created_at desc
        limit 40
    ),
    settings_row as (
        select
            coalesce(starter_max_claims_per_device, 1) as max_claims_per_device,
            coalesce(starter_max_claims_per_ip, 2) as max_claims_per_ip,
            coalesce(starter_max_claims_per_subnet, 5) as max_claims_per_subnet,
            coalesce(starter_ip_window_hours, 168) as ip_window_hours,
            coalesce(starter_require_turnstile, true) as require_turnstile,
            coalesce(starter_block_disposable_emails, true) as block_disposable_emails
        from public.app_settings
        where id = 1
    )
    select jsonb_build_object(
        'window_days', v_days,
        'granularity', case when v_days = 1 then 'hour' else 'day' end,
        'generated_at', v_now,
        'overview', jsonb_build_object(
            'total_signups', (select count(*) from window_users),
            'signups_24h', (select count(*) from auth.users where created_at >= v_since_24h),
            'confirmed_unclaimed', (
                select count(*) from window_users
                where email_confirmed_at is not null
                  and coalesce(starter_quota_status, 'unclaimed') = 'unclaimed'
            ),
            'unconfirmed_signups', (
                select count(*) from window_users
                where email_confirmed_at is null
            ),
            'fingerprinted_signups', (select count(*) from window_fingerprints),
            'claims_granted', (select count(*) from window_claims where status = 'granted'),
            'claims_denied', (select count(*) from window_claims where status = 'denied'),
            'multi_account_devices', (select count(*) from device_clusters_all where account_count >= 2),
            'multi_account_ips', (select count(*) from ip_clusters_all where account_count >= 2),
            'multi_account_subnets', (select count(*) from subnet_clusters_all where account_count >= 3)
        ),
        'settings', coalesce((select to_jsonb(s) from settings_row s), '{}'::jsonb),
        'velocity', coalesce(
            (
                select jsonb_agg(
                    jsonb_build_object(
                        'bucket', bucket,
                        'signups', signups,
                        'granted', granted,
                        'denied', denied
                    )
                    order by bucket asc
                )
                from velocity
            ),
            '[]'::jsonb
        ),
        'denial_reasons', coalesce(
            (
                select jsonb_agg(
                    jsonb_build_object('reason', reason, 'total', total)
                    order by total desc
                )
                from denial_reasons
            ),
            '[]'::jsonb
        ),
        'same_device_clusters', coalesce(
            (
                select jsonb_agg(
                    jsonb_build_object(
                        'hash_short', left(device_id_hash, 12),
                        'account_count', account_count,
                        'signup_count', signup_count,
                        'claim_attempts', claim_attempts,
                        'granted_count', granted_count,
                        'denied_count', denied_count,
                        'platforms', coalesce(platforms, array[]::text[]),
                        'sample_emails', coalesce(sample_emails, array[]::text[]),
                        'first_seen', first_seen,
                        'last_seen', last_seen
                    )
                    order by account_count desc, denied_count desc, last_seen desc
                )
                from (
                    select * from device_clusters_all
                    order by account_count desc, denied_count desc, last_seen desc
                    limit 30
                ) top_dev
            ),
            '[]'::jsonb
        ),
        'same_ip_clusters', coalesce(
            (
                select jsonb_agg(
                    jsonb_build_object(
                        'hash_short', left(ip_hash, 12),
                        'account_count', account_count,
                        'signup_count', signup_count,
                        'claim_attempts', claim_attempts,
                        'granted_count', granted_count,
                        'denied_count', denied_count,
                        'platforms', coalesce(platforms, array[]::text[]),
                        'sample_emails', coalesce(sample_emails, array[]::text[]),
                        'first_seen', first_seen,
                        'last_seen', last_seen
                    )
                    order by account_count desc, denied_count desc, last_seen desc
                )
                from (
                    select * from ip_clusters_all
                    order by account_count desc, denied_count desc, last_seen desc
                    limit 30
                ) top_ip
            ),
            '[]'::jsonb
        ),
        'same_subnet_clusters', coalesce(
            (
                select jsonb_agg(
                    jsonb_build_object(
                        'hash_short', left(ip_subnet_hash, 12),
                        'account_count', account_count,
                        'signup_count', signup_count,
                        'claim_attempts', claim_attempts,
                        'granted_count', granted_count,
                        'denied_count', denied_count,
                        'platforms', coalesce(platforms, array[]::text[]),
                        'sample_emails', coalesce(sample_emails, array[]::text[]),
                        'first_seen', first_seen,
                        'last_seen', last_seen
                    )
                    order by account_count desc, denied_count desc, last_seen desc
                )
                from (
                    select * from subnet_clusters_all
                    order by account_count desc, denied_count desc, last_seen desc
                    limit 30
                ) top_sub
            ),
            '[]'::jsonb
        ),
        'recent_denied_claims', coalesce(
            (
                select jsonb_agg(
                    jsonb_build_object(
                        'id', id,
                        'user_id', user_id,
                        'email', email,
                        'denial_reason', denial_reason,
                        'platform', platform,
                        'device_hash_short', device_hash_short,
                        'ip_hash_short', ip_hash_short,
                        'subnet_hash_short', subnet_hash_short,
                        'created_at', created_at
                    )
                    order by created_at desc
                )
                from recent_denied
            ),
            '[]'::jsonb
        )
    )
    into v_result;

    return v_result;
end;
$$;

revoke all on function public.admin_abuse_summary(integer) from public, anon, authenticated;
grant execute on function public.admin_abuse_summary(integer) to service_role;
