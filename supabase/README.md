# Openmi Supabase Backend & Schema

This directory contains the SQL migrations, Row-Level Security (RLS) policies, Storage bucket policies, and website-specific Edge Functions for the shared Openmi Supabase project (`umjlmqeghfrfpduhkits`).

> **Cross-repo ownership:** Openmi is a single project split across `openmi-website`, [`Openmi-cli`](https://github.com/LOWENDLAGANI/Openmi-cli), and [`Openmi-Android`](https://github.com/LOWENDLAGANI/Openmi-Android). All SQL migrations are mirrored in `supabase/migrations/` here so public readers and security auditors can inspect every table definition, RPC, RLS policy, and Storage rule directly in this repository without hopping across repos.

## Key Tables & RLS Coverage

| Area | Tables / Buckets | Key Migration Files |
| --- | --- | --- |
| Auth & Device Pairing | `device_codes`, `quick_login_codes` | `20261126000001_create_device_codes.sql`, `20261212000001_quick_login_codes.sql` |
| Quotas, Passes & Payments | `user_credits`, `payment_requests`, `credit_ledger`, `coin_redeem_codes`, `referral_invites` | `20261126000002_create_user_credits.sql`, `20261126000004_subscription_passes_and_payments.sql`, `20261202000004_unified_quota_and_payg.sql`, `20261203000001_pre_release_payment_security_fixes.sql` |
| Web Builder & Hosting | `builder_projects`, `builder_project_versions`, `builder_project_messages`, `published_sites`, `composio_connections`, `project_backends`, `sql_migrations` | `20261207000001_builder_projects_and_sites.sql`, `20261207000002_composio_supabase_connections.sql`, `20261207000005_builder_security_and_fixes.sql`, `20261207000006_builder_hardening.sql` |
| Storage Buckets | `receipts` (private, user-scoped upload/read), `published-sites` (public read for published HTML/assets, service-role write) | `20261126000004_subscription_passes_and_payments.sql`, `20261207000001_builder_projects_and_sites.sql` |
| Security Hardening | RLS lockdown across user/admin tables, service-role-only RPC grants | `20261130000002_audit_fixes.sql`, `20261211000002_security_hardening_rls.sql` |
| App Settings & Feature Flags | `app_settings` (`captcha_enabled`, `adblock_guard_enabled`, etc.) | `20261126000003_create_app_settings.sql`, `20261204000001_add_captcha_enabled.sql`, `20261212000002_add_adblock_guard_enabled.sql` |

## Edge Functions (`supabase/functions/`)

- `builder-chat` — Authenticated AI code generation streaming endpoint (`verify_jwt = true`).
- `account-delete` — Authenticated self-service account & storage purge (`verify_jwt = true`).
- `builder-publish` — Subdomain publishing, unpublishing, remixing, plus public config/slug-check/view routes (`verify_jwt = false`, enforces `verifyAuthenticatedUser()` on all mutating user routes).
- `composio-supabase` — BYO Supabase OAuth & SQL migration runner (`verify_jwt = false` solely for the signed OAuth browser `GET ?action=callback`; all other routes require `verifyAuthenticatedUser()`).
- `quick-login` — One-time expiring cross-device login codes (`verify_jwt = false` solely for `POST /exchange`; `/issue` requires `verifyAuthenticatedUser()`).

## Security Invariants

1. **Fail-closed Turnstile & rate limiting:** `_shared/turnstile.ts` and `_shared/rate_limit.ts` fail closed if secrets are missing or Upstash/DB is unreachable. Local development bypasses require explicit `TURNSTILE_BYPASS_DEV=true` or `RATE_LIMIT_BYPASS_DEV=true`.
2. **Strict CORS:** `_shared/cors.ts` restricts `Access-Control-Allow-Origin` to `https://www.openmi.space` (and `https://openmi.space`, plus optional `CORS_ALLOWED_ORIGINS` for dev/preview). Never use `*`.
3. **JWT gateway check:** New Edge Functions MUST leave `verify_jwt = true` unless they explicitly expose an unauthenticated route and call `verifyAuthenticatedUser()` on every authenticated route.
