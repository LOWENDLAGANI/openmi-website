-- Allow users to generate API payment identifier codes without specifying target amount or currency upfront.
-- Admin enters the exact converted USD balance to credit when approving the code.

ALTER TABLE public.proxy_topup_requests
  ALTER COLUMN amount_usd DROP NOT NULL,
  ALTER COLUMN amount_usd SET DEFAULT NULL,
  ALTER COLUMN paid_currency SET DEFAULT 'ANY';

ALTER TABLE public.proxy_topup_requests
  DROP CONSTRAINT IF EXISTS proxy_topup_requests_amount_usd_check;

ALTER TABLE public.proxy_topup_requests
  ADD CONSTRAINT proxy_topup_requests_amount_usd_check
  CHECK (amount_usd IS NULL OR amount_usd >= 0);

NOTIFY pgrst, 'reload schema';
