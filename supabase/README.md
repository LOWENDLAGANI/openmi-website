# Openmi Supabase Backend & Schema

This directory contains the SQL migrations, Row-Level Security (RLS) policies, Storage bucket policies, and website-specific Edge Functions for the shared Openmi Supabase project (`umjlmqeghfrfpduhkits`).

> **Cross-repo ownership:** Openmi is a single project split across `openmi-website`, [`Openmi-cli`](https://github.com/LOWENDLAGANI/Openmi-cli), and [`Openmi-Android`](https://github.com/LOWENDLAGANI/Openmi-Android). All SQL migrations are mirrored in `supabase/migrations/` here so public readers and security auditors can inspect every table definition, RPC, RLS policy, and Storage rule directly in this repository without hopping across repos.

## Key Tables & RLS Coverage

| Area | Tables / Buckets | Key Migration Files |
| --- | --- | --- |
| Auth & Device Pairing | `device_codes`, `quick_login_codes` | `20261126000001_create_device_codes.sql`, `20261212000001_quick_login_codes.sql` |
| Quotas, Passes & Payments | `user_credits`, `payment_requests`, `credit_ledger`, `coin_redeem_codes`, `referral_invites` | `20261126000002_create_user_credits.sql`, `20261126000004_subscription_passes_and_payments.sql`, `20261202000004_unified_quota_and_payg.sql`, `20261203000001_pre_release_payment_security_fixes.sql` |
| Storage Buckets | `receipts` (private, user-scoped upload/read) | `20261126000004_subscription_passes_and_payments.sql` |
| Security Hardening | RLS lockdown across user/admin tables, service-role-only RPC grants | `20261130000002_audit_fixes.sql` |
| App Settings & Feature Flags | `app_settings` (`captcha_enabled`, `adblock_guard_enabled`, etc.) | `20261126000003_create_app_settings.sql`, `20261204000001_add_captcha_enabled.sql`, `20261212000002_add_adblock_guard_enabled.sql` |
| User Error Reports | `error_reports` (service-role only) | `20261223000003_error_reports.sql` |
| Pricing Discounts | `discounts`, `discount_users` (service-role only), pricing helpers (`get_checkout_pricing`, `get_checkout_discount`) | `20261226000002_pricing_discounts.sql` |

## Edge Functions (`supabase/functions/`)

- `account-delete` — Authenticated self-service account & storage purge (`verify_jwt = true`).
- `discounts` — Public pricing preview / optional authenticated exact pricing for `/pay`, `/receipt`, `/dashboard`, and the landing pricing ledger (`verify_jwt = false`; anonymous requests see global discounts only, Bearer user JWTs get user-specific and first-purchase-eligible pricing).
- `claim-compensation` — Authenticated click-to-claim endpoint for per-recipient email compensation links (`verify_jwt = true`).
- `paygate` — PayGate.to USD card / Apple Pay / Google Pay checkout that settles as USDC on Polygon (`verify_jwt = false`; the GET callback is gated by a per-order key + PayGate.to RSA signature and re-verifies against `payment-status.php`, while POST actions require `verifyAuthenticatedUser()`). Configure the Supabase secrets `PAYGATE_WALLET` (0x Polygon USDC payout address), `PAYGATE_API_DOMAIN` (dedicated API endpoint), and `PAYGATE_CHECKOUT_DOMAIN` (hosted checkout domain).
- `quick-login` — One-time expiring cross-device login codes (`verify_jwt = false` solely for `POST /exchange`; `/issue` requires `verifyAuthenticatedUser()`).
- `track` — Lightweight privacy-friendly funnel analytics ingestion.
- `track` also accepts private, rate-limited error reports from the website, CLI, and Android app. To email each report to the operator, set the Supabase secrets `ERROR_REPORT_EMAIL` and `RESEND_API_KEY`; `ERROR_REPORT_FROM_EMAIL` optionally overrides the sender. Reports are still stored if email delivery is not configured.

## Security Invariants

1. **Fail-open hybrid rate limiting:** `_shared/rate_limit.ts` always enforces a per-isolate in-memory limit as a fast L1 guard and automatic fallback, and syncs distributed counts to Upstash Redis in a single atomic `EVAL` when configured and healthy. If Upstash is missing, unreachable, or over quota, it trips a 60s circuit breaker and fails open to the local in-memory limiter (high-volume `track` funnel analytics stays local-only). Local development bypasses require explicit `RATE_LIMIT_BYPASS_DEV=true`.
2. **Strict CORS:** `_shared/cors.ts` restricts `Access-Control-Allow-Origin` to `https://www.openmi.space` (and `https://openmi.space`, plus optional `CORS_ALLOWED_ORIGINS` for dev/preview). Never use `*`.
3. **JWT gateway check:** New Edge Functions MUST leave `verify_jwt = true` unless they explicitly expose an unauthenticated route and call `verifyAuthenticatedUser()` on every authenticated route.
