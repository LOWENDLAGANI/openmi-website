-- Multi-key management (named, expiring, revocable) + rich usage history for Openmi API Proxy.

CREATE TABLE IF NOT EXISTS public.proxy_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT 'Default Key',
  key_hash text NOT NULL UNIQUE,
  key_prefix text NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  total_cost numeric(14, 6) NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_proxy_api_keys_user
  ON public.proxy_api_keys (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_proxy_api_keys_hash
  ON public.proxy_api_keys (key_hash);

-- Backfill any legacy single keys stored directly on public.users
INSERT INTO public.proxy_api_keys (user_id, name, key_hash, key_prefix, created_at)
SELECT u.id, 'Default Key', u.api_key_hash, COALESCE(u.api_key_prefix, 'opm_live_'), u.created_at
FROM public.users u
WHERE u.api_key_hash IS NOT NULL
ON CONFLICT (key_hash) DO NOTHING;

-- Enrich usage_logs so history shows full per-request details
ALTER TABLE public.usage_logs
  ADD COLUMN IF NOT EXISTS api_key_id uuid REFERENCES public.proxy_api_keys(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS api_key_name text,
  ADD COLUMN IF NOT EXISTS api_key_prefix text,
  ADD COLUMN IF NOT EXISTS total_tokens integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status_code integer NOT NULL DEFAULT 200,
  ADD COLUMN IF NOT EXISTS is_stream boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS latency_ms integer NOT NULL DEFAULT 0;

UPDATE public.usage_logs
SET total_tokens = prompt_tokens + completion_tokens
WHERE total_tokens = 0 AND (prompt_tokens > 0 OR completion_tokens > 0);

-- RLS for proxy_api_keys
ALTER TABLE public.proxy_api_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "proxy_api_keys_select_own" ON public.proxy_api_keys;
CREATE POLICY "proxy_api_keys_select_own"
  ON public.proxy_api_keys
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT SELECT ON TABLE public.proxy_api_keys TO authenticated;
GRANT ALL ON TABLE public.proxy_api_keys TO service_role;

-- Replace deduct_proxy_credits with optional key & telemetry fields (backwards compatible)
DROP FUNCTION IF EXISTS public.deduct_proxy_credits(uuid, text, integer, integer, numeric);

CREATE OR REPLACE FUNCTION public.deduct_proxy_credits(
  p_user_id uuid,
  p_model text,
  p_prompt_tokens integer,
  p_completion_tokens integer,
  p_cost numeric,
  p_api_key_id uuid DEFAULT NULL,
  p_api_key_name text DEFAULT NULL,
  p_api_key_prefix text DEFAULT NULL,
  p_status_code integer DEFAULT 200,
  p_is_stream boolean DEFAULT false,
  p_latency_ms integer DEFAULT 0
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cost numeric(14, 6) := GREATEST(0, COALESCE(p_cost, 0));
  v_prompt integer := GREATEST(0, COALESCE(p_prompt_tokens, 0));
  v_completion integer := GREATEST(0, COALESCE(p_completion_tokens, 0));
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

  IF p_api_key_id IS NOT NULL THEN
    UPDATE public.proxy_api_keys
    SET
      request_count = request_count + 1,
      total_cost = total_cost + v_cost,
      last_used_at = now()
    WHERE id = p_api_key_id AND user_id = p_user_id;
  END IF;

  INSERT INTO public.usage_logs (
    user_id,
    api_key_id,
    api_key_name,
    api_key_prefix,
    model,
    prompt_tokens,
    completion_tokens,
    total_tokens,
    cost_deducted,
    status_code,
    is_stream,
    latency_ms
  )
  VALUES (
    p_user_id,
    p_api_key_id,
    NULLIF(trim(COALESCE(p_api_key_name, '')), ''),
    NULLIF(trim(COALESCE(p_api_key_prefix, '')), ''),
    COALESCE(NULLIF(trim(p_model), ''), 'unknown'),
    v_prompt,
    v_completion,
    v_prompt + v_completion,
    v_cost,
    COALESCE(p_status_code, 200),
    COALESCE(p_is_stream, false),
    GREATEST(0, COALESCE(p_latency_ms, 0))
  );

  RETURN v_remaining;
END;
$$;

REVOKE ALL ON FUNCTION public.deduct_proxy_credits(uuid, text, integer, integer, numeric, uuid, text, text, integer, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deduct_proxy_credits(uuid, text, integer, integer, numeric, uuid, text, text, integer, boolean, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
