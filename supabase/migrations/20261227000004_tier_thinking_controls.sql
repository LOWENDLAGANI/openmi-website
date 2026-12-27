-- Per-tier thinking / reasoning toggles controlled via the Openmi Admin Panel.
-- Defaults to true for all tiers so existing behavior is preserved until an admin
-- disables thinking for Free, Paid, or Ultra managed Openmi Cloud requests.
-- When disabled for a user's tier, /functions/v1/chat sends reasoning_effort="none"
-- first and automatically falls back to reasoning_effort="low" if the upstream model
-- rejects "none". BYOK requests are unaffected.

alter table public.app_settings
  add column if not exists free_thinking_enabled boolean not null default true,
  add column if not exists paid_thinking_enabled boolean not null default true,
  add column if not exists ultra_thinking_enabled boolean not null default true;

comment on column public.app_settings.free_thinking_enabled is
  'When false, managed Openmi Cloud chat requests from Free-tier users auto-use no thinking ("none") with automatic fallback to "low".';

comment on column public.app_settings.paid_thinking_enabled is
  'When false, managed Openmi Cloud chat requests from Paid-tier users auto-use no thinking ("none") with automatic fallback to "low".';

comment on column public.app_settings.ultra_thinking_enabled is
  'When false, managed Openmi Cloud chat requests from Ultra-tier users auto-use no thinking ("none") with automatic fallback to "low".';
