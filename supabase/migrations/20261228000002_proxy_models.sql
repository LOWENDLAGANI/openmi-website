-- Curated API Proxy Models catalog
-- Allows admins to control exactly which models are shown on /api-models and /api/v1/models.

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
