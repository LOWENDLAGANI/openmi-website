-- Client version enforcement for Android and CLI (and Desktop) backed by app_settings.
-- Starts disabled by default so admins can configure minimum versions and enable
-- enforcement from the Admin Panel after shipping builds that send version headers.

alter table public.app_settings
  add column if not exists min_app_version text not null default '',
  add column if not exists force_update boolean not null default false,
  add column if not exists min_cli_version text not null default '',
  add column if not exists cli_force_update boolean not null default false,
  add column if not exists min_desktop_version text not null default '',
  add column if not exists desktop_force_update boolean not null default false,
  add column if not exists version_block_message text not null default '';

comment on column public.app_settings.min_app_version is
  'Minimum allowed Openmi-Android version (semver, e.g. 2.0.4). Enforced when force_update = true.';
comment on column public.app_settings.force_update is
  'When true and min_app_version is set, older or headerless Android clients are blocked with HTTP 426.';
comment on column public.app_settings.min_cli_version is
  'Minimum allowed Openmi-cli version (semver, e.g. 2.7.2). Enforced when cli_force_update = true.';
comment on column public.app_settings.cli_force_update is
  'When true and min_cli_version is set, older or headerless CLI clients are blocked with HTTP 426.';
comment on column public.app_settings.version_block_message is
  'Optional custom message shown to clients blocked by version enforcement.';

-- Pure semver comparator: returns -1 if a < b, 0 if a = b, 1 if a > b, or null if invalid.
create or replace function public.compare_semver(p_a text, p_b text)
returns integer
language plpgsql
immutable
as $$
declare
  v_a_raw text := ltrim(trim(coalesce(p_a, '')), 'vV');
  v_b_raw text := ltrim(trim(coalesce(p_b, '')), 'vV');
  v_a_core text;
  v_b_core text;
  v_a_pre text;
  v_b_pre text;
  v_a_parts text[];
  v_b_parts text[];
  v_a_num integer;
  v_b_num integer;
  i integer;
begin
  if v_a_raw = '' or v_b_raw = '' then
    return null;
  end if;

  -- Strip +build metadata
  v_a_raw := split_part(v_a_raw, '+', 1);
  v_b_raw := split_part(v_b_raw, '+', 1);

  -- Separate core from -prerelease
  v_a_core := split_part(v_a_raw, '-', 1);
  v_b_core := split_part(v_b_raw, '-', 1);
  v_a_pre := case when position('-' in v_a_raw) > 0 then substring(v_a_raw from position('-' in v_a_raw) + 1) else '' end;
  v_b_pre := case when position('-' in v_b_raw) > 0 then substring(v_b_raw from position('-' in v_b_raw) + 1) else '' end;

  if v_a_core !~ '^[0-9]+(\.[0-9]+){0,3}$' or v_b_core !~ '^[0-9]+(\.[0-9]+){0,3}$' then
    return null;
  end if;

  v_a_parts := string_to_array(v_a_core, '.');
  v_b_parts := string_to_array(v_b_core, '.');

  for i in 1..greatest(array_length(v_a_parts, 1), array_length(v_b_parts, 1)) loop
    v_a_num := coalesce(v_a_parts[i], '0')::integer;
    v_b_num := coalesce(v_b_parts[i], '0')::integer;
    if v_a_num < v_b_num then
      return -1;
    elsif v_a_num > v_b_num then
      return 1;
    end if;
  end loop;

  -- Same core version: stable > prerelease
  if v_a_pre = '' and v_b_pre <> '' then
    return 1;
  elsif v_a_pre <> '' and v_b_pre = '' then
    return -1;
  elsif v_a_pre < v_b_pre then
    return -1;
  elsif v_a_pre > v_b_pre then
    return 1;
  end if;

  return 0;
end;
$$;

-- Public, non-sensitive version gate check RPC.
-- Callable by anon/authenticated clients at startup and by Edge Functions via service_role.
create or replace function public.check_client_version(
  p_platform text default null,
  p_version text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings record;
  v_platform text := lower(trim(coalesce(p_platform, '')));
  v_version text := trim(coalesce(p_version, ''));
  v_min_version text := '';
  v_enforced boolean := false;
  v_cmp integer;
  v_custom_msg text := '';
  v_default_msg text;
  v_download_url text := 'https://www.openmi.space/download';
begin
  select
    coalesce(min_app_version, '') as min_app_version,
    coalesce(force_update, false) as force_update,
    coalesce(min_cli_version, '') as min_cli_version,
    coalesce(cli_force_update, false) as cli_force_update,
    coalesce(min_desktop_version, '') as min_desktop_version,
    coalesce(desktop_force_update, false) as desktop_force_update,
    coalesce(version_block_message, '') as version_block_message
  into v_settings
  from public.app_settings
  where id = 1;

  if not found then
    return jsonb_build_object(
      'allowed', true,
      'platform', coalesce(nullif(v_platform, ''), 'unknown'),
      'current_version', v_version,
      'min_version', '',
      'force_update', false,
      'reason', 'ok',
      'download_url', v_download_url,
      'message', ''
    );
  end if;

  v_custom_msg := trim(v_settings.version_block_message);

  -- Web browser clients are always up to date.
  if v_platform = 'web' then
    return jsonb_build_object(
      'allowed', true,
      'platform', 'web',
      'current_version', v_version,
      'min_version', '',
      'force_update', false,
      'reason', 'ok',
      'download_url', v_download_url,
      'message', ''
    );
  end if;

  if v_platform in ('android', 'mobile') then
    v_platform := 'android';
    v_min_version := trim(v_settings.min_app_version);
    v_enforced := v_settings.force_update and v_min_version <> '';
  elsif v_platform in ('cli', 'tui', 'terminal') then
    v_platform := 'cli';
    v_min_version := trim(v_settings.min_cli_version);
    v_enforced := v_settings.cli_force_update and v_min_version <> '';
  elsif v_platform = 'desktop' then
    v_min_version := trim(v_settings.min_desktop_version);
    v_enforced := v_settings.desktop_force_update and v_min_version <> '';
  else
    -- Unknown / missing platform header (legacy client).
    -- Block whenever Android or CLI version enforcement is active.
    if (v_settings.force_update and trim(v_settings.min_app_version) <> '')
       or (v_settings.cli_force_update and trim(v_settings.min_cli_version) <> '') then
      v_default_msg := 'Your Openmi client version is outdated and no longer supported. Please update to the latest version at ' || v_download_url;
      return jsonb_build_object(
        'allowed', false,
        'platform', 'unknown',
        'current_version', v_version,
        'min_version', coalesce(nullif(trim(v_settings.min_app_version), ''), trim(v_settings.min_cli_version)),
        'min_android_version', trim(v_settings.min_app_version),
        'min_cli_version', trim(v_settings.min_cli_version),
        'force_update', true,
        'reason', 'missing_version_header',
        'download_url', v_download_url,
        'message', coalesce(nullif(v_custom_msg, ''), v_default_msg)
      );
    end if;

    return jsonb_build_object(
      'allowed', true,
      'platform', 'unknown',
      'current_version', v_version,
      'min_version', '',
      'force_update', false,
      'reason', 'ok',
      'download_url', v_download_url,
      'message', ''
    );
  end if;

  if not v_enforced then
    return jsonb_build_object(
      'allowed', true,
      'platform', v_platform,
      'current_version', v_version,
      'min_version', v_min_version,
      'force_update', false,
      'reason', 'ok',
      'download_url', v_download_url,
      'message', ''
    );
  end if;

  v_cmp := public.compare_semver(v_version, v_min_version);

  if v_cmp is null then
    v_default_msg := 'Your Openmi ' || upper(v_platform) || ' version could not be verified. Minimum required version is v' || v_min_version || '. Please update at ' || v_download_url;
    return jsonb_build_object(
      'allowed', false,
      'platform', v_platform,
      'current_version', v_version,
      'min_version', v_min_version,
      'force_update', true,
      'reason', 'missing_version_header',
      'download_url', v_download_url,
      'message', coalesce(nullif(v_custom_msg, ''), v_default_msg)
    );
  end if;

  if v_cmp < 0 then
    v_default_msg := 'Openmi ' || upper(v_platform) || ' v' || ltrim(v_version, 'vV') || ' is no longer supported. Minimum required version is v' || v_min_version || '. Please update to continue.';
    return jsonb_build_object(
      'allowed', false,
      'platform', v_platform,
      'current_version', v_version,
      'min_version', v_min_version,
      'force_update', true,
      'reason', 'version_outdated',
      'download_url', v_download_url,
      'message', coalesce(nullif(v_custom_msg, ''), v_default_msg)
    );
  end if;

  return jsonb_build_object(
    'allowed', true,
    'platform', v_platform,
    'current_version', v_version,
    'min_version', v_min_version,
    'force_update', true,
    'reason', 'ok',
    'download_url', v_download_url,
    'message', ''
  );
end;
$$;

revoke all on function public.compare_semver(text, text) from public;
grant execute on function public.compare_semver(text, text) to anon, authenticated, service_role;

revoke all on function public.check_client_version(text, text) from public;
grant execute on function public.check_client_version(text, text) to anon, authenticated, service_role;
