-- SociaBuzz API Credit Top-Up Requests table
-- Users submit a top-up request from /dashboard#api-keys, pay in any currency on SociaBuzz,
-- and credits are converted to USD and added to public.users.credits_remaining upon approval.

CREATE TABLE IF NOT EXISTS public.proxy_topup_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  reference_code text NOT NULL UNIQUE,
  amount_usd numeric(14, 6) NOT NULL CHECK (amount_usd > 0),
  paid_currency text NOT NULL DEFAULT 'MYR',
  paid_amount numeric(14, 2),
  sociabuzz_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  admin_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_proxy_topup_requests_user
  ON public.proxy_topup_requests (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_proxy_topup_requests_status
  ON public.proxy_topup_requests (status, created_at DESC);

ALTER TABLE public.proxy_topup_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "proxy_topup_requests_select_own" ON public.proxy_topup_requests;
CREATE POLICY "proxy_topup_requests_select_own"
  ON public.proxy_topup_requests
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT SELECT ON TABLE public.proxy_topup_requests TO authenticated;
GRANT ALL ON TABLE public.proxy_topup_requests TO service_role;

NOTIFY pgrst, 'reload schema';
