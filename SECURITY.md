# Security Policy

## Supported Versions

Security fixes are applied continuously to the `main` branch of `LOWENDLAGANI/openmi-website` and deployed to `https://www.openmi.space`.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, report them privately using one of the following channels:

1. **GitHub Private Vulnerability Reporting:** Use the [Security Advisories](https://github.com/LOWENDLAGANI/openmi-website/security/advisories/new) form on this repository.
2. **Email:** Send details to **support@openmi.space** with `[SECURITY]` in the subject line.

Please include:
- A clear description of the vulnerability and affected endpoint/file.
- Steps to reproduce or a minimal proof of concept.
- Potential impact and any suggested remediation.

We aim to acknowledge reports within **48 hours** and provide a remediation timeline within **5 business days**.

## Security Architecture Notes

- **Database & RLS:** All Supabase SQL migrations and Row-Level Security policies (including `published_sites`, `user_credits`, `payment_requests`, and the private `receipts` bucket) are mirrored in [`supabase/migrations/`](./supabase/migrations/) and documented in [`supabase/README.md`](./supabase/README.md).
- **Fail-Closed Controls:** Edge Function Turnstile verification (`supabase/functions/_shared/turnstile.ts`) and Upstash rate limiting (`supabase/functions/_shared/rate_limit.ts`) fail closed when secrets are missing or upstream services are unreachable.
- **CORS:** Edge Functions restrict `Access-Control-Allow-Origin` to `https://www.openmi.space` (plus `https://openmi.space` and optional `CORS_ALLOWED_ORIGINS` for dev/preview).
- **User-Published Sites Isolation:** `middleware.ts` and `builder-publish` support serving published user apps on a dedicated registrable domain via `USER_SITES_DOMAIN` (e.g. `openmi.app`) with automatic `308` redirects from legacy `*.openmi.space` subdomains, plus `Origin-Agent-Cluster: ?1` and `Cross-Origin-Opener-Policy: same-origin` headers.
- **Admin Panel:** Supports a dedicated `ADMIN_SESSION_SECRET` cookie signing key, Upstash-backed server-side session revocation (`logout` and `revoke_all`), brute-force IP lockout, and optional RFC 6238 TOTP 2FA (`ADMIN_TOTP_SECRET`).
- **CSP:** `vercel.json` intentionally includes `script-src 'unsafe-inline'` for small inline boot scripts on static HTML pages.
