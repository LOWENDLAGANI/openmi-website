-- Increase Quota Top-Up / Reward conversion rate from 250,000 to 1,000,000 (1M)
-- never-expiring tokens per RM 1 / Reward Coin.
-- Existing user balances are intentionally left untouched.

alter table public.app_settings
    alter column coin_quota_units set default 1000000;

update public.app_settings
set coin_quota_units = 1000000
where id = 1;
