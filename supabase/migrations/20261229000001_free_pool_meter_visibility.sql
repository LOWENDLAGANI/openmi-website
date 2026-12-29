-- Admin toggle to show or hide the Openmi Free Pool meter on /models.
-- Defaults to true so existing deployments keep the meter visible until turned off.

alter table public.app_settings
    add column if not exists free_pool_meter_visible boolean not null default true;

comment on column public.app_settings.free_pool_meter_visible is
    'When false, hides the Openmi Free Pool availability meter strip on the public /models page.';

-- Public read-only RPC returning non-sensitive /models display settings for anon clients.
create or replace function public.get_models_page_config()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_visible boolean := true;
begin
    select coalesce(free_pool_meter_visible, true)
      into v_visible
      from public.app_settings
     where id = 1;

    return jsonb_build_object(
        'free_pool_meter_visible', coalesce(v_visible, true)
    );
end;
$$;

revoke all on function public.get_models_page_config() from public;
grant execute on function public.get_models_page_config() to anon, authenticated, service_role;
