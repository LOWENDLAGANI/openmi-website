-- Dedicated model catalog for Openmi Android Chat Mode (personal companion assistant).
-- Stored separately from `models` (coding/agentic catalog) so admins can configure
-- dedicated Base URLs, API keys, fallbacks, plan gating, and pricing for Chat Mode.

alter table public.app_settings
  add column if not exists chat_models jsonb not null default '[]'::jsonb;
