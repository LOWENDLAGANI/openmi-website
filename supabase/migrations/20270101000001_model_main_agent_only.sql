-- Per-model "main_agent_only" policy trigger controlled via the Openmi Admin Panel.
-- Stored as `main_agent_only: true` on individual entries inside `app_settings.models`
-- and `app_settings.chat_models`.
--
-- When enabled for a model, clients (Android, Desktop, Web) disable Swarm, Subagents,
-- custom helper agents, and auxiliary sub-harnesses (such as Desktop Computer Use),
-- leaving only the main agent active for that model.
--
-- Public read-only RPC returning only the list of model IDs with `main_agent_only = true`
-- so clients can enforce the policy even if `/functions/v1/models` has not yet been
-- redeployed to forward the `main_agent_only` field.

create or replace function public.get_model_agent_policies()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_models jsonb := '[]'::jsonb;
    v_chat_models jsonb := '[]'::jsonb;
begin
    select coalesce(models, '[]'::jsonb), coalesce(chat_models, '[]'::jsonb)
      into v_models, v_chat_models
      from public.app_settings
     where id = 1;

    return jsonb_build_object(
        'main_agent_only_models',
        coalesce((
            select jsonb_agg(distinct (elem->>'id'))
              from jsonb_array_elements(coalesce(v_models, '[]'::jsonb)) as elem
             where coalesce((elem->>'main_agent_only')::boolean, false) = true
               and nullif(btrim(coalesce(elem->>'id', '')), '') is not null
        ), '[]'::jsonb),
        'main_agent_only_chat_models',
        coalesce((
            select jsonb_agg(distinct (elem->>'id'))
              from jsonb_array_elements(coalesce(v_chat_models, '[]'::jsonb)) as elem
             where coalesce((elem->>'main_agent_only')::boolean, false) = true
               and nullif(btrim(coalesce(elem->>'id', '')), '') is not null
        ), '[]'::jsonb)
    );
end;
$$;

revoke all on function public.get_model_agent_policies() from public;
grant execute on function public.get_model_agent_policies() to anon, authenticated, service_role;
