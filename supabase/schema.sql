-- Standalone schema.sql for the Openmi Straitly.ai AI Credit Proxy
-- Mirror of supabase/migrations/20261228000001_straitly_api_proxy.sql
-- Safe to run in the Supabase SQL Editor (idempotent).

CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  api_key_hash text UNIQUE,
  api_key_prefix text,
  credits_remaining numeric(14, 6) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower
  ON public.users (lower(email));

CREATE INDEX IF NOT EXISTS idx_users_api_key_hash
  ON public.users (api_key_hash)
  WHERE api_key_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  model text NOT NULL,
  prompt_tokens integer NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens integer NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  cost_deducted numeric(14, 6) NOT NULL DEFAULT 0 CHECK (cost_deducted >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_usage_logs_user_created
  ON public.usage_logs (user_id, created_at DESC);

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usage_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "users_select_own" ON public.users;
CREATE POLICY "users_select_own"
  ON public.users
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

DROP POLICY IF EXISTS "usage_logs_select_own" ON public.usage_logs;
CREATE POLICY "usage_logs_select_own"
  ON public.usage_logs
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.deduct_proxy_credits(
  p_user_id uuid,
  p_model text,
  p_prompt_tokens integer,
  p_completion_tokens integer,
  p_cost numeric
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cost numeric(14, 6) := GREATEST(0, COALESCE(p_cost, 0));
  v_remaining numeric(14, 6);
BEGIN
  UPDATE public.users
  SET
    credits_remaining = GREATEST(0, credits_remaining - v_cost),
    updated_at = now()
  WHERE id = p_user_id
  RETURNING credits_remaining INTO v_remaining;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proxy user % not found', p_user_id;
  END IF;

  INSERT INTO public.usage_logs (
    user_id,
    model,
    prompt_tokens,
    completion_tokens,
    cost_deducted
  )
  VALUES (
    p_user_id,
    COALESCE(NULLIF(trim(p_model), ''), 'unknown'),
    GREATEST(0, COALESCE(p_prompt_tokens, 0)),
    GREATEST(0, COALESCE(p_completion_tokens, 0)),
    v_cost
  );

  RETURN v_remaining;
END;
$$;

REVOKE ALL ON FUNCTION public.deduct_proxy_credits(uuid, text, integer, integer, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deduct_proxy_credits(uuid, text, integer, integer, numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.topup_proxy_credits(
  p_user_id uuid DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_amount numeric DEFAULT 0
)
RETURNS TABLE (
  user_id uuid,
  email text,
  credits_remaining numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_amount numeric(14, 6) := COALESCE(p_amount, 0);
  v_target_id uuid;
  v_target_email text;
BEGIN
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Top-up amount must be greater than 0';
  END IF;

  IF p_user_id IS NOT NULL THEN
    SELECT au.id, au.email INTO v_target_id, v_target_email
    FROM auth.users au
    WHERE au.id = p_user_id;
  ELSIF p_email IS NOT NULL AND trim(p_email) <> '' THEN
    SELECT au.id, au.email INTO v_target_id, v_target_email
    FROM auth.users au
    WHERE lower(au.email) = lower(trim(p_email))
    LIMIT 1;
  ELSE
    RAISE EXCEPTION 'Either user_id or email is required';
  END IF;

  IF v_target_id IS NULL THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  INSERT INTO public.users (id, email, credits_remaining, updated_at)
  VALUES (v_target_id, COALESCE(v_target_email, trim(COALESCE(p_email, ''))), v_amount, now())
  ON CONFLICT (id) DO UPDATE
  SET
    email = COALESCE(NULLIF(EXCLUDED.email, ''), public.users.email),
    credits_remaining = public.users.credits_remaining + v_amount,
    updated_at = now();

  RETURN QUERY
  SELECT u.id, u.email, u.credits_remaining
  FROM public.users u
  WHERE u.id = v_target_id;
END;
$$;

REVOKE ALL ON FUNCTION public.topup_proxy_credits(uuid, text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.topup_proxy_credits(uuid, text, numeric) TO service_role;

GRANT USAGE ON SCHEMA public TO service_role, authenticated;
GRANT ALL ON TABLE public.users TO service_role;
GRANT ALL ON TABLE public.usage_logs TO service_role;
GRANT SELECT ON TABLE public.users TO authenticated;
GRANT SELECT ON TABLE public.usage_logs TO authenticated;

CREATE TABLE IF NOT EXISTS public.proxy_models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id text NOT NULL UNIQUE,
  display_name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'general',
  context_window integer NOT NULL DEFAULT 128000 CHECK (context_window > 0),
  prompt_price_per_1m numeric(10, 4),
  completion_price_per_1m numeric(10, 4),
  is_enabled boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_proxy_models_enabled_sort
  ON public.proxy_models (is_enabled, sort_order, display_name);

ALTER TABLE public.proxy_models ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "proxy_models_select_enabled" ON public.proxy_models;
CREATE POLICY "proxy_models_select_enabled"
  ON public.proxy_models
  FOR SELECT
  TO anon, authenticated
  USING (is_enabled = true);

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT SELECT ON TABLE public.proxy_models TO anon, authenticated;
GRANT ALL ON TABLE public.proxy_models TO service_role;

NOTIFY pgrst, 'reload schema';

