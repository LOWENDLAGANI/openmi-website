# Openmi Ecosystem — Five Documents Before You Vibe Code

**Completed Security, Access, Data, Threat & Launch Compliance Package**
- **Audit Date:** 2026-12-11
- **Last Re-Checked:** 2026-12-19
- **Source Checklist:** *Aprendio — Five Documents Before You Vibe Code (2026)*
- **Scope (All 4 Connected Repositories + Shared Openmi Cloud Backend):**
  1. **Web, Admin Panel & Edge Functions:** `LOWENDLAGANI/openmi-website` (`www.openmi.space`, Vercel + Supabase) — *Note: `/build` web builder, `middleware.ts`, `advertise.html`, and `ads.js` / `guard.js` were completely removed; `vercel.json` security headers (HSTS, CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy), admin header-auth lockout enforcement, and `privacy.html` accuracy were fixed.*
  2. **Android App:** `LOWENDLAGANI/Openmi-Android` (`com.minetallest.openmi`, Kotlin / Jetpack Compose + embedded PRoot Linux)
  3. **Desktop App:** `LOWENDLAGANI/Openmi-Desktop` (Windows Desktop client)
  4. **Terminal CLI/TUI:** `LOWENDLAGANI/Openmi-cli` (Rust `ratatui` TUI + headless CI agent for Windows, Linux, macOS, Termux)
  5. **Shared Backend:** Openmi Cloud / Supabase (`umjlmqeghfrfpduhkits.supabase.co`), Upstash Redis, Resend, Cloudflare Turnstile, SociaBuzz

> **2026-12-16 / 2026-12-19 Re-Check Summary (Fixed & Removed Items):**
> - **[FIXED 2026-12-16 — Web]** `ads.js` / `guard.js` third-party ad iframes and `advertise.html` removed completely; `privacy.html` accurately reflects zero third-party ads.
> - **[FIXED 2026-12-16 — Web]** `vercel.json` now enforces `Strict-Transport-Security`, `Content-Security-Policy`, `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy` on `www.openmi.space`.
> - **[FIXED 2026-12-16 — Web]** Web builder (`/build`, `builder-chat`, `builder-publish`, `composio-supabase`) and `middleware.ts` were removed from `openmi-website`.
> - **[FIXED — Admin Panel]** Admin header-auth lockout bypass in `admin-panel/api/_supabase.js` is fixed (header passphrase auth enforces the same Upstash IP lockout and failure delay as `POST /api/auth`, and lockout fails closed when Upstash is unconfigured).
> - **[FIXED 2026-12-16 — Web & Backend]** `free_starter_quota` unified to `2,000,000` (2M) across migrations, backend fallbacks, admin panel, and site copy.
> - **[FIXED 2026-12-16 — Android]** Verified OAuth PKCE S256 + `state`, Android Keystore AES-GCM `securePrefs` + `allowBackup="false"`, `network_security_config.xml` `cleartextTrafficPermitted="false"` (loopback-only exception), `resolveAllowedPath()` + risky `run_command` confirmation, fail-closed APK & Linux rootfs SHA-256 verification, and fail-closed `SOCIABUZZ_WEBHOOK_TOKEN` (`sociabuzz-webhook`). Added server-side `/auth/v1/logout` revocation on sign-out (`OpenmiApi.kt`, `MainViewModel.kt`).
> - **[FIXED 2026-12-16 — CLI]** Fixed `web_fetch` redirect SSRF bypass + DNS pinning (`web_fetch.rs`), defaulted `UserSettings.auto_approve` to `false` (`PermissionMode::Ask`), made boot auto-update opt-in (`OPENMI_AUTO_UPDATE=1`) with GitHub host pinning (`cmd/update.rs`), enforced Windows owner-only ACLs (`fs_atomic.rs`), guarded `read_file`/`grep` on sensitive paths like `.env` and `.ssh` (`permissions.rs`), and added `/auth/v1/logout` revocation (`cmd/logout.rs`).
> - **[FIXED 2026-12-16 — Desktop]** Verified OS keyring (`keyring`) token storage, Tauri minisign Ed25519 updater signature verification, strict CSP, and zero persisted plaintext keys. Changed default `permissionMode` to `"ask"` (`appStore.ts`) and added `/auth/v1/logout` revocation (`src-tauri/src/auth.rs`).
> - Historical audit entries below are preserved and explicitly marked `[HISTORICAL]` for traceability; remaining open items (e.g. CLI Ed25519 release signing, automated Dependabot/audit workflows) remain tracked.

> **Checkbox Standard (per Section 00 of the checklist):**
> A box is ticked `[x]` **only** when the protection is verifiably built, enforced, and complete across the ecosystem. Partial implementations or controls with known bypasses remain `[ ]` with exact file paths and remediation steps documented.

---

## 01 — SECURITY RULES

*How Openmi handles what people type in, how secrets stay out of the code, how brute-force is stopped, and how encryption and updates work.*

### `[ ]` 1. Is every field checked on the server before anything is saved, not just in the browser?

**Status:** **Mostly implemented on the backend, with specific server-side validation gaps to close.**

- **`openmi-website` (Supabase Edge Functions & Admin Panel API):**
  - **[HISTORICAL — REMOVED]** **Builder Chat (`supabase/functions/builder-chat/index.ts:218-310`):** Server validated HTTP method (`POST`), UTF-8 payload size (`MAX_REQUEST_BYTES = 1,500,000`), JSON structure, prompt length (`MAX_PROMPT_CHARS = 16,000`), file count (`<= 50`), single-file length (`<= 100,000`), total files length (`<= 450,000`), and Paid Pass status for `supabase_backend`. *(Historical gap on `body.model` tier validation was fixed and the web builder was subsequently removed.)*
  - **[HISTORICAL — REMOVED]** **Builder Publish (`supabase/functions/builder-publish/index.ts:495-796`):** Server validated slug format & reserved words, UUIDs, title length, path traversal, bundle size, tier site-count quotas, and slug ownership. *(Web builder removed from `openmi-website`.)*
  - **[HISTORICAL — REMOVED]** **BYO Supabase / Composio (`supabase/functions/composio-supabase/index.ts:980-1336`):** Server validated UUIDs, project refs, manual Supabase URLs & anon keys, proxy URL allowlist, and server-side SQL linting. *(Web builder removed from `openmi-website`.)*
  - **[HISTORICAL — REMOVED]** **Subdomain Routing (`middleware.ts:91-111, 440-447`):** Validated subdomain slug regex, reserved hostnames, and rejected `\0`, `\`, and `..` path traversal after `decodeURIComponent`. *(`middleware.ts` removed from `openmi-website`.)*
  - **Admin Panel API (`admin-panel/api/*.js`):** Enforces a 1 MB request body cap (`_supabase.js`), numeric bounds and URL/SSRF IP checks on `settings.js`, and enum/type checks across `payments.js`, `users.js`, `codes.js`, `sponsors.js`, `sites.js`, and `waitlist.js`.
    - **[HISTORICAL — FIXED]** `admin-panel/api/diagnostics.js` SSRF check and `admin-panel/api/sites.js` PostgREST filter sanitization were hardened on 2026-12-11.
- **`Openmi-Android`:**
  - Receipt uploads enforce a 5 MB streaming cap and MIME allowlist (`image/png`, `image/jpeg`, `image/webp`, `application/pdf`) both on-device (`OpenmiActivity.kt:293-346`, `MainViewModel.kt:970-982`) and server-side (`supabase/functions/payments/index.ts:16-22`). Deep-link `plan` params are allowlisted (`MainViewModel.kt:913, 930`).
  - **[HISTORICAL — FIXED 2026-12-16]** Local agent file tools (`OpenmiToolExecutor.kt`, `resolvePath()`) previously lacked workspace confinement and `run_command` confirmation; verified fixed on 2026-12-16.
- **`Openmi-cli`:**
  - CLI flags are strictly typed via `clap` (`crates/openmi-cli/src/main.rs:55-264`). File tools route through `PathGuard` (`crates/openmi-platform/src/path_guard.rs:20-181`) with canonicalization, `O_NOFOLLOW` on Unix, special-file rejection, and size caps.
  - **[HISTORICAL — FIXED 2026-12-16]** `web_fetch` (`crates/openmi-core/src/web_fetch.rs`) redirect SSRF bypass and DNS pinning were fixed on 2026-12-16.

---

### `[ ]` 2. What happens when someone types code into a form instead of a message?

**Status:** **Strong isolation across web forms and Android/CLI; historical `ads.js`, `advertise.html`, and web builder entries are preserved below for traceability.**

- **Website Forms, Dashboard & Admin Panel (`openmi-website`):**
  - `dashboard.js`, `pay.js`, `provider.js`, `repo-analyzer.js`, `admin-panel/public/app.js`, and `admin-panel/api/_email.js` escape dynamic strings with `escapeHtml()` / `escapeAttr()` before DOM insertion; `settings.js` and `app.js` use `textContent`.
  - **[HISTORICAL — REMOVED]** **CRITICAL GAP (`ads.js:71-82`):** Third-party Adsterra ad banners were previously mounted in `<iframe srcdoc="...">` without a `sandbox` attribute. First sandboxed on 2026-12-11, then `ads.js` and `guard.js` were completely removed on 2026-12-16.
  - **[HISTORICAL — REMOVED]** **Minor Gap (`advertise.html:316-334`):** `renderPackages()` previously interpolated backend fields into `innerHTML` without `escapeHtml()`. Fixed on 2026-12-11; `advertise.html` was subsequently removed from `openmi-website`.
- **[HISTORICAL — REMOVED] Web Builder & Published Sites (`openmi-website`):**
  - **[HISTORICAL — REMOVED]** **Live Preview (`builder/src/components/PreviewPane.tsx:261-267`):** Ran AI/user HTML inside `<iframe sandbox="allow-scripts allow-forms allow-modals allow-popups" srcDoc={srcDoc} />` (no `allow-same-origin`).
  - **[HISTORICAL — REMOVED]** **Published Apps (`<slug>.openmi.space` via `middleware.ts`):** Isolated per-app on separate subdomains with CSP and security headers (`middleware.ts` and the web builder were removed from `openmi-website`).
  - **SQL Injection:** All Openmi DB queries use parameterized Supabase JS / PostgREST calls. *(Historical BYO Supabase SQL linter `lintSqlMigration()` was removed along with the web builder.)*
- **`Openmi-Android`:**
  - Markdown rendering (`ui/Markdown.kt`) is pure Jetpack Compose `AnnotatedString` (no HTML/WebView rendering -> immune to HTML/JS XSS).
  - The single `WebView` (`ReceiptScreen.kt:657-739`, Cloudflare Turnstile) loads static inline HTML, but enables `MIXED_CONTENT_COMPATIBILITY_MODE` (`L691`) and lacks a navigation-blocking `WebViewClient`.
  - **[HISTORICAL — FIXED 2026-12-16]** Prompt-injection shell/path gaps (`run_command` confirmation and `resolveAllowedPath()`) were fixed on 2026-12-16.
- **`Openmi-cli`:**
  - Workspace trust gates `.openmi/settings.json` shell hooks, `permissions.allow`, and `.openmi/mcp.json` servers (`trust.rs`, `mcp.rs:78-112`, with `env_clear()` + allowlist). Browser URL launcher blocks shell metacharacters (`browser.rs:7-55`).
  - **Remaining Gaps (with 2026-12-16 fixes noted):** (1) **[HISTORICAL — FIXED 2026-12-16]** `UserSettings::default()` now defaults `auto_approve` to `false` (`PermissionMode::Ask`); (2) `OPENMI.md`/`CLAUDE.md`/`AGENTS.md` and `.openmi/skills/*.md` load without workspace trust checks; (3) **[HISTORICAL — FIXED 2026-12-16]** `read_file`/`grep` now guard `.env`/`.ssh`; (4) `exec_spawn_agent` (`core/src/session.rs:1134-1142`) omits `PreToolUse`/`PostToolUse` hooks; (5) terminal output (`tui/render.rs:379-381`, `output/text.rs:36-77`) does not strip ANSI/OSC escape sequences (e.g., OSC 52 clipboard injection).

---

### `[ ]` 3. Where do the passwords and keys live? Show me they aren't written into the code

**Status:** **Zero private/server secrets committed to any of the repos; Android Keystore encryption verified on 2026-12-16; CLI token storage remains tracked.**

- **Server & Cloud Secrets (NOT in code):**
  - **Vercel Env Vars (`admin-panel/`):** `ADMIN_PASSPHRASE`, `ADMIN_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `RESEND_API_KEY`. *(Historical: `middleware.ts` and `OPENMI_EDGE_VIEW_SECRET` were removed with the web builder.)*
  - **Supabase Edge Function Secrets:** `SUPABASE_SERVICE_ROLE_KEY`, `OPENROUTER_API_KEY` / `OPENAI_API_KEY`, `TURNSTILE_SECRET_KEY`, `SOCIABUZZ_WEBHOOK_TOKEN`, `UPSTASH_REDIS_REST_TOKEN`, `ADMIN_PASSPHRASE`. *(Historical: `COMPOSIO_API_KEY` and `OAUTH_STATE_SECRET` belonged to the removed web builder.)*
  - **Supabase Database:** `app_settings` stores LLM API keys (masked on read via `maskApiKey()` in `admin-panel/api/settings.js`); user BYOK keys are stored in `user_providers` encrypted with **AES-256-GCM** at rest (`provider.js:99`) and never persisted locally on Android or CLI.
  - **Verified Clean Repo Audit:** No `.env` files, `sb_secret_`, `service_role`, `sk-`, or `re_` keys exist in `openmi-website`, `Openmi-Android`, or `Openmi-cli`. Only intentionally public client keys appear in source:
    - Supabase publishable anon key (`sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db`) & URL (`https://umjlmqeghfrfpduhkits.supabase.co`)
    - Cloudflare Turnstile public site key (`0x4AAAAAAGYHL3ohFluM7wM3`)
- **Android Release Signing Keys (`Openmi-Android/app/build.gradle.kts:67-98`):**
  - Read from environment variables or gitignored `keystore.properties`. *(Minor gap: `L96` silently falls back to the debug keystore if release keystore vars are unset.)*
- **Client-Side Secret Storage Gaps:**
  - **[HISTORICAL — FIXED 2026-12-16]** **CRITICAL GAP (`Openmi-Android` — `SettingsStore.kt` & `AndroidManifest.xml`):** Previously stored tokens and `admin_passphrase` in plaintext `SharedPreferences` with `allowBackup="true"`. Fixed with Android Keystore AES-GCM `securePrefs` and `allowBackup="false"`.
  - **MEDIUM GAP (`Openmi-cli` — `auth/store.rs:11-101`, `fs_atomic.rs:13-41`):** Stores `access_token` and `refresh_token` as plaintext JSON in `~/.config/openmi/credentials.json` (no OS keyring). *(Windows owner-only ACLs were added on 2026-12-16.)* Also `openmi login --token <JWT>` exposes tokens in shell history and process listings (`cmd/login.rs:7-34`).

---

### `[ ]` 4. How many wrong passwords before a login is slowed down or locked?

**Status:** **Enforced on web admin login (including header auth, failing closed when Upstash is unconfigured) & Edge Functions; Android admin passphrase & web email sign-in Turnstile remain tracked.**

| Surface | Current Limit / Lockout | Enforcement Location | Open Gaps |
|---|---|---|---|
| **Web Admin Login (`POST /api/auth` & header auth)** | **5 failed attempts** → **15-minute (900s) IP lockout** + **350 ms delay** per failure | `admin-panel/api/auth.js`, `_supabase.js` (`requireAdminAuth`), `_upstash.js` | **[HISTORICAL — FIXED]** Header-auth lockout bypass was closed in `requireAdminAuth()` and `reserveAdminLoginAttempt()` now fails closed (`503`) if Upstash Redis is unconfigured or unavailable. |
| **Android In-App Admin (`mobile-admin`)** | **None (unlimited attempts)** | `Openmi-Android/supabase/functions/mobile-admin/index.ts:88-104` | **MEDIUM GAP:** Uses `timingSafeEqual` on `X-Openmi-Admin-Passphrase`, but has **no rate limit or lockout** — any signed-in user can brute-force the passphrase. |
| **End-User Email Sign-In / Sign-Up** | Supabase GoTrue built-in rate limits; **Cloudflare Turnstile** on web Sign-Up (`app.js:157, 183`) & Device Approve (`app.js:258, 293`) | Supabase Auth + `turnstile.js` | Email **sign-in** (`app.js:215`, Android `OpenmiApi.kt:52`) has no Turnstile CAPTCHA and no custom account lockout beyond Supabase defaults. |
| **CLI Device-Login Polling** | Honors server `interval` (5s) + `expires_in` (600s); increases delay on `429` / `"slow_down"` | `Openmi-cli/crates/openmi-cli/src/auth/device_flow.rs:211-298` | Solid client backoff; server-side limits enforced in `/functions/v1/cli-auth`. |
| **Edge Function Rate Limits** | `quick-login`, `account-delete`, `track` use fail-closed Upstash IP/user rate limits | `_shared/rate_limit.ts` | **[HISTORICAL — REMOVED]** `builder-chat`, `builder-publish`, and `composio-supabase` were removed from `openmi-website`. |

---

### `[ ]` 5. Is client data encrypted, and who installs updates, and how often?

**Status:** **TLS, web security headers, Android cleartext restriction, and Supabase at-rest encryption are active; CLI updater signature verification and automated dependency patching remain tracked.**

- **Encryption in Transit:**
  - Web & APIs run over HTTPS/TLS via Vercel and Supabase; `Openmi-cli` uses pure-Rust `rustls` with Mozilla WebPKI roots (`Cargo.toml:25`) and zero certificate-bypass flags.
  - **[HISTORICAL — FIXED 2026-12-16]** `openmi-website/vercel.json` and `admin-panel/vercel.json` now enforce `Strict-Transport-Security`, CSP, `X-Frame-Options`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`. *(Historical reference to `middleware.ts` removed with the web builder.)*
  - **[HISTORICAL — FIXED 2026-12-16]** `Openmi-Android/app/src/main/res/xml/network_security_config.xml` now enforces `cleartextTrafficPermitted="false"` with a loopback-only exception.
  - **Low Gap (`Openmi-cli`):** `--api-url` / `OPENMI_API_URL` does not enforce `https://` for remote hosts.
- **Encryption at Rest:**
  - Supabase encrypts PostgreSQL and Storage at rest; BYOK keys are additionally encrypted with AES-256-GCM.
  - Local device storage on Android (workspace, chats) and CLI (`credentials.json`, `sessions/*.json`) relies on OS disk encryption (Android auth tokens use Keystore AES-GCM).
- **Updates — Who Installs Them & How Often:**
  - **Server / Infrastructure:** Managed automatically by **Supabase** (Postgres, Auth, Storage, Deno Edge runtime) and **Vercel** (Node/Edge runtime).
  - **Application Dependencies:** Currently **manual** by the repository maintainer (`LOWENDLAGANI`). **GAP:** No automated `npm audit` / `cargo audit` schedule in `openmi-website` (`@supabase/supabase-js@2` is loaded unpinned from `esm.sh` without SRI hashes; historical `builder/package-lock.json` was removed with the web builder). `Openmi-cli` commits `Cargo.lock` for reproducible builds.
  - **Client Self-Updaters (Supply-Chain Gaps):**
    - **`Openmi-cli` (`cmd/update.rs:115-291`, `install.sh`, `install.ps1`):** **[HISTORICAL — PARTIALLY FIXED 2026-12-16]** Boot auto-update is now opt-in (`OPENMI_AUTO_UPDATE=1`) with GitHub host pinning and fail-closed `SHA256SUMS.txt`, **but still lacks cryptographic signature verification (Ed25519/minisign/cosign)**.
    - **[HISTORICAL — FIXED 2026-12-16]** **`Openmi-Android` (`OpenmiUpdater.kt`, `OpenmiBootstrapManager.kt`):** Fail-closed APK and Linux rootfs SHA-256 verification verified on 2026-12-16.

---

## 02 — LOGIN RULES

*Who signs in, how long they stay in, what each role can see, and who can change permissions.*

### `[ ]` 1. Who signs in? Clients, your team, you as admin. Does each have their own sign-in?

**Status:** **End-users have individual accounts; Admin access uses a shared passphrase with optional TOTP MFA (no per-admin accounts).**

1. **Clients / End-Users (Individual Accounts):**
   - **Web (`/login`, `/verify`):** Individual Supabase Auth accounts via **Google OAuth**, **GitHub OAuth**, or **Email + Password** (min 6 chars; email verification enforced server-side for accounts created on/after `2026-12-02T00:00:00Z` in `_shared/auth.ts:6, 39-53`). Account linking/unlinking supported in `/settings`. No TOTP/MFA yet.
   - **CLI / TUI (`Openmi-cli`):** Individual sign-in via **Device-Code Flow** (`POST /functions/v1/cli-auth/start` → browser approval on `/verify?code=XXXX-XXXX` → `poll`) or fallback `openmi login --token`.
   - **Android (`Openmi-Android`):** Individual sign-in via Email/Password or Google/GitHub OAuth (`openmi://auth-callback`). **[HISTORICAL — FIXED 2026-12-16]** OAuth PKCE S256 + `state` verified on 2026-12-16.
2. **Team / Support Staff:** **Not separated** — there is currently no dedicated support/staff role.
3. **Admin (Owner):**
   - **Web Admin Panel (`admin-panel/`):** Authenticates with `ADMIN_PASSPHRASE` (+ optional `ADMIN_TOTP_SECRET` 2FA). **GAP:** No individual admin accounts, and all audit entries are recorded as `"admin-panel"`.
   - **Android In-App Admin Panel (`mobile-admin`):** Hidden behind 10 taps on the Openmi logo; authorizes a valid Supabase user JWT **plus** `app_metadata.role == "admin"`, `admin_emails` allowlist, or `X-Openmi-Admin-Passphrase`.
4. **Guests (Unauthenticated):** Public marketing pages, `/try` repo analyzer (3 prompts / 1M tokens per 48h), and `/waitlist`. *(Historical: `/advertise` and `<slug>.openmi.space` web builder sites were removed from `openmi-website`.)*

---

### `[ ]` 2. How long before someone is signed out automatically, and is that enforced on the server?

**Status:** **Server-enforced JWT expiry works for end-users, but admin logout and Android/CLI client logouts do not revoke sessions server-side.**

- **End-Users (Web, Android, CLI):**
  - Access JWTs expire per Supabase Auth configuration (default **1 hour**) and auto-refresh via refresh tokens (Android refreshes 90s before expiry; CLI refreshes 60s before expiry; Web uses Supabase JS `autoRefreshToken: true`).
  - **Server-Side Enforcement:** Every protected Edge Function explicitly calls `admin.auth.getUser(bearer)` (`_shared/auth.ts:13-56`, `mobile-admin/index.ts:68`), which validates against live Supabase Auth state and immediately rejects expired tokens, deleted users, banned users (`banned_until > now`), and unverified post-cutoff emails — even though `supabase/config.toml` sets `verify_jwt = false` to allow CORS preflight and public actions.
  - **MEDIUM GAPS:**
    1. **`Openmi-cli` (`cmd/logout.rs:5-10`)** and **`Openmi-Android` (`MainViewModel.kt:730-755`)** only delete local credentials on logout — **neither calls `POST /auth/v1/logout`** to revoke the refresh token server-side.
    2. There is **no "Sign out all devices" or active-sessions management UI** in `settings.html`.
- **Web Admin Panel (`admin-panel/api/_supabase.js:5, 20-68`):**
  - Signed `HttpOnly; SameSite=Strict; Secure` cookie expires automatically after **12 hours** (`SESSION_TTL_SECONDS = 43200`), enforced server-side via HMAC verification and timestamp check.
  - **GAP:** Cookie is stateless — `DELETE /api/auth` clears the browser cookie but cannot revoke a stolen cookie server-side until 12h expiry or `ADMIN_PASSPHRASE` rotation.

---

### `[x]` 3. What can each type of person see: their own files, all clients, billing, settings?

*Least-privilege RBAC matrix across the entire Openmi ecosystem:*

| Resource / Capability | Guest (`anon`) | End-User (Free) | End-User (Paid / Ultra) | Admin (`admin-panel` & `mobile-admin`) |
|---|---|---|---|---|
| **Marketing, Docs, `/try` Demo** | Read + limited demo | Read | Read | Full access |
| **Own Builder Projects, Versions, Chat History** | None | Read / Write (RLS `auth.uid() = user_id`) | Read / Write (RLS) | Full access (`service_role`) |
| **Published Sites (`*.openmi.space`)** | Read non-flagged via RPC + public bucket | Publish up to **3** sites (static) | Publish up to **25** (Paid) / **100** (Ultra) sites + BYO Supabase | View all, flag/unflag takedowns (HTTP 451), delete |
| **BYOK AI Provider Keys (`/provider`)** | None | Manage own keys (masked hint only) | Manage own keys (masked hint only) | View/manage via DB (`service_role`) |
| **Own Billing, Credits, Passes, Receipts (`/pay`, `/dashboard`)** | View public pricing | View own credits/ledger; submit payments/receipts | Same + higher quotas & Paid/Ultra models | View **all** clients' billing, approve/reject payments, view signed receipts (10m URL), grant/deduct coins & passes |
| **Other Clients' Accounts / Files / Receipts** | **None** | **None** | **None** | **All clients** (search, ban/unban, delete, reset usage/debt) |
| **CLI / Android Local Workspace & Shell** | N/A | Own local machine/device files | Own local machine/device files | N/A (local to user's device) |
| **Global System Settings, LLM Keys, Feature Flags, Sponsors, Waitlist** | None | None | None | **Full Read / Write** (`app_settings`, `cli_sponsors`, `windows_waitlist`, `redeem_codes`, notifications) |

> **IMPORTANT RLS GAP TO FIX BEFORE LAUNCH (`supabase/migrations/20261207000001_builder_projects_and_sites.sql:140-146`):**
> The `published_sites_owner_all` policy (`FOR ALL`) allows an authenticated site owner to run `UPDATE published_sites SET is_flagged = false, is_published = true` directly via PostgREST, bypassing admin moderation takedowns. Restrict `published_sites` writes to `service_role` (through `builder-publish`) or protect `is_flagged`/`flag_reason` with a trigger.

---

### `[ ]` 4. Who can change those permissions, and is it written down?

- **Who can change permissions today:**
  - **User tiers, bans, passes, feature flags (`ai_enabled`, `captcha_enabled`, `topup_paused`), and `admin_emails`:** Anyone holding `ADMIN_PASSPHRASE` (via `admin-panel/` or Android `mobile-admin`), or any user with `app_metadata.role == "admin"` / email in `OPENMI_ADMIN_EMAILS`.
  - **Database schema, RLS policies, and environment secrets:** Supabase & Vercel project owners (`LOWENDLAGANI`).
- **Is it written down?**
  - **Now documented in this file**, but previously there was no formal RBAC/permission-change runbook in the repositories, and no per-operator audit trail on the web admin panel (only `mobile-admin` writes user-attributed audit logs).

---

## 03 — DATA RULES

*What client information Openmi keeps, how payments are handled, where data lives, when it is deleted, and which privacy laws apply.*

### `[ ]` 1. What client information does it keep? Is every item something the service actually needs?

**Inventory of Stored Data (All 3 Repos):**

| Data Store | Data Kept | Business Purpose / Necessity |
|---|---|---|
| **Supabase Postgres (`auth.users`)** | User UUID, email, OAuth provider metadata (Google/GitHub name/handle), password hash, timestamps, `banned_until` | Core authentication, account linking, abuse enforcement |
| **Supabase Postgres (App Tables)** | `user_credits`, `credit_ledger`, `payment_requests` (SociaBuzz ref, amount, note, `receipt_path`), `device_codes` (`user_email`, `user_code`), `redeem_codes`/`claims`, `referrals`, `user_providers` (AES-256-GCM BYOK keys), `windows_waitlist` (email), `cli_sponsors` (brand, URL, `contact_email`, `receipt_path`), `app_settings` | Credits/quota billing, payment verification, CLI login, referrals, BYOK routing, waitlist & sponsor management |
| **Supabase Postgres (Builder Tables — Historical)** | **[HISTORICAL — WEB BUILDER REMOVED]** `builder_projects`, `builder_versions`, `published_sites`, `site_remixes`, `user_supabase_connections`, `builder_project_backends`, `builder_migrations_log` | Legacy tables from the removed web builder; `published_sites` cleanup is handled on account deletion |
| **Supabase Storage** | `receipts` (private bucket: PNG/JPEG/WEBP/PDF payment proofs ≤ 5 MB); `published-sites` (legacy public bucket from removed web builder) | Manual payment verification; legacy published sites |
| **Upstash Redis** | Temporary rate-limit keys containing `userId` and **client IP** (TTL 60s–3600s) | Brute-force protection, API rate limiting |
| **Resend (Transactional Email)** | User email, coin balance, plan, pass expiry, payment ref, operator notes | Payment & billing notifications |
| **Browser Storage (`openmi-website`)** | Supabase Auth tokens (`localStorage`), referral/currency/demo state, 48h demo cookies (`openmi_demo_cid`/`used`), 12h admin cookie (`openmi_admin_session`) | Session persistence, demo quota, admin auth |
| **Android Local Device (`Openmi-Android`)** | Keystore-encrypted `securePrefs` (auth tokens, admin passphrase) & `SharedPreferences` (settings, up to 40 chat conversations), Linux rootfs, workspace files, `.openmi_memory.md`, downloaded update APKs | On-device coding assistant & Termux/PRoot runtime (Zero analytics/crash SDKs) |
| **CLI Local Machine (`Openmi-cli`)** | `~/.config/openmi/credentials.json`, `settings.json`, `trusted_workspaces.json`, `mcp.json`, `projects/*/memory.md`, `~/.local/share/openmi/sessions/*.json` (full transcripts + base64 images), `~/.cache/openmi/models.json`. Undo checkpoints are **in-memory only**. | Local CLI auth, config, session resumption (Zero telemetry/analytics) |

- **COMPLIANCE GAP (Privacy Policy Discrepancies in `openmi-website/privacy.html` — Historical & Current):**
  1. **[HISTORICAL — REMOVED]** `ads.js` (Adsterra) and `guard.js` were completely removed on 2026-12-16; `privacy.html` accurately states zero third-party ads.
  2. **[HISTORICAL — FIXED 2026-12-11]** Subprocessor disclosures (`ipwho.is`, `api.country.is`, `open.er-api.com`, Upstash, Resend, Cloudflare Turnstile, Vercel Analytics) were updated in `privacy.html`; Composio was removed with the web builder.

---

### `[x]` 2. Does any card number touch our database, or does the payment provider hold it?

**Confirmed NO across all three repositories (`openmi-website`, `Openmi-Android`, `Openmi-cli`).**
- **Zero credit card numbers, CVVs, or banking credentials** ever touch Openmi's forms, apps, servers, or database.
- Web (`/pay`, `pay.js:17, 506-518`) and Android (`PlansScreen.kt:99-117`, Chrome Custom Tabs) redirect externally to **SociaBuzz** (`https://sociabuzz.com/minetallestmc/tribe`). CLI (`openmi upgrade`) simply opens `/pay` in the user's browser.
- Openmi only stores an intent code (`OM-XXXXXX`), SociaBuzz webhook metadata (amount, currency, supporter email, note), and optional user-uploaded payment receipt images/PDFs in the private `receipts` Supabase Storage bucket (accessed via 10-minute signed URLs).
- *(Historical security note: `SOCIABUZZ_WEBHOOK_TOKEN` fail-closed verification was confirmed on 2026-12-16.)*

---

### `[ ]` 3. Is it encrypted all the way from the form to the database, and where is that database?

- **In Transit:** Form/App → Vercel / Supabase Edge Functions → Postgres/Storage runs over **HTTPS / TLS** (`https://umjlmqeghfrfpduhkits.supabase.co`).
  - **[HISTORICAL — FIXED 2026-12-16]** HSTS is active in `vercel.json` and `admin-panel/vercel.json`, and `Openmi-Android` `network_security_config.xml` sets `cleartextTrafficPermitted="false"` (loopback-only exception).
- **At Rest:** Managed encryption at rest by **Supabase** (PostgreSQL + S3-backed Storage), plus **AES-256-GCM** for BYOK API keys.
- **Database Provider & Region:** Hosted on **Supabase** (project ref `umjlmqeghfrfpduhkits`, likely **`ap-southeast-1` (Singapore)** based on mock metadata & MYR primary market). **GAP:** Confirm and keep the exact production database region and cross-border data transfer details verified in `privacy.html`.

---

### `[ ]` 4. When is it deleted after a client leaves, and who checks that it happened?

**Status:** **Web self-service deletion & Storage cleanup implemented; Android in-app deletion, CLI session purge, and verification owner remain tracked.**

- **What exists today:**
  - Postgres user tables have `REFERENCES auth.users(id) ON DELETE CASCADE`.
  - Web self-service deletion (`supabase/functions/account-delete/index.ts`, wired from `settings.html`/`settings.js`) purges `receipts` and `published-sites` Storage objects, deletes email-keyed `windows_waitlist` and `cli_sponsors` rows, and deletes the user from `auth.users`.
  - Admins can delete a user via `admin-panel/api/users.js` (`DELETE /auth/v1/admin/users/{userId}` with `receipts` Storage cleanup).
- **Remaining gaps:**
  1. **Android In-App Deletion:** Verify/provide in-app account deletion in `Openmi-Android` (Google Play requirement).
  2. **Client Local Data:** `Openmi-Android` sign-out leaves local chats & `.openmi_memory.md` on disk; `Openmi-cli` has no command to purge `~/.local/share/openmi/sessions/*.json` (written with default umask rather than `0600`).
  3. **Retention Verification Owner:** Maintain a named owner / automated verification checklist for retention timelines. *(Historical: Composio account revocation no longer applies after web builder removal.)*

---

### `[ ]` 5. Which countries do our clients live in, and which law applies to each?

Openmi is a globally accessible SaaS/developer tool priced in **MYR** (Malaysia) with **SociaBuzz** (Indonesia/SEA) and global OAuth/web access. Regional privacy law disclosures (GDPR, UK GDPR, LGPD, PIPEDA, PDPA Malaysia, UU PDP Indonesia, CCPA) were added to `privacy.html` on 2026-12-11; operational readiness (e.g., DPO/breach procedures and legal review) remains tracked below. *(Historical: Adsterra ad-consent requirements no longer apply since `ads.js` was removed.)*

| Where Clients Live | Applicable Law(s) | Current Status | Required Actions Before Launch |
|---|---|---|---|
| **European Union** | **GDPR** | `[ ]` Policy updated; operational review pending | Verify legal basis, data subject rights (access/erasure/portability/objection), controller identity, SCCs/international transfer notice, and 30-day deletion SLA. |
| **United Kingdom** | **UK GDPR & DPA 2018** | `[ ]` Policy updated; operational review pending | Same as GDPR + UK ICO complaint right & UK international transfer mechanism. |
| **Brazil** | **LGPD** | `[ ]` Policy updated; operational review pending | Verify LGPD legal bases, data subject rights (Art. 18), and Encarregado (DPO) contact email. |
| **Canada** | **PIPEDA** (plus provincial laws in **Alberta PIPA**, **British Columbia PIPA**, **Québec Law 25**) | `[ ]` Policy updated; operational review pending | Verify breach notification process, privacy officer contact, and Québec Law 25 cross-border transfer disclosure. |
| **Malaysia** *(Primary currency: MYR)* | **PDPA 2010 (as amended 2024)** | `[ ]` Policy updated; operational review pending | Verify PDPA-compliant privacy notice (English + Bahasa Melayu if targeting Malaysian consumers), data breach notification & DPO appointment readiness. |
| **Indonesia** *(SociaBuzz market)* | **UU PDP (Law No. 27/2022)** | `[ ]` Policy updated; operational review pending | Verify explicit consent, purpose limitation, 3×24h breach notification readiness, right to erasure/correction. |
| **United States** | **CCPA / CPRA** (California) & state privacy laws | `[ ]` Policy updated; operational review pending | Verify right to know/delete/opt-out disclosures. *(Historical: Adsterra ad-sharing opt-out no longer applies.)* |

---

## 04 — THREAT MAP

*Every way someone could break into Openmi across Web, Admin Panel, Edge Functions, Android, and CLI — with risk ratings, current protections, and open issues.*

### `[x]` 1. Is every way in listed, with a risk rating for each?

| # | Way In (Entry Point) | Repo(s) | Risk Rating | Current Protection | Status / Historical Note |
|---|---|---|---|---|---|
| 1 | **[HISTORICAL — REMOVED]** **Third-Party Ad Banners (`ads.js`)** | `openmi-website` | **CRITICAL** *(historical)* | Sandboxed on 2026-12-11; `ads.js` & `guard.js` completely removed on 2026-12-16 | **Closed (removed).** |
| 2 | **[HISTORICAL — FIXED 2026-12-16]** **Android OAuth Deep Link (`openmi://auth-callback`)** | `Openmi-Android` | **CRITICAL** *(historical)* | PKCE S256 + `state` verified on 2026-12-16 | **Closed (fixed).** |
| 3 | **[HISTORICAL — FIXED 2026-12-16]** **Android Local Secret Storage & Cloud Backup** | `Openmi-Android` | **CRITICAL** *(historical)* | Android Keystore AES-GCM `securePrefs` + `allowBackup="false"` verified on 2026-12-16 | **Closed (fixed).** |
| 4 | **Login Pages & Device Login (`/login`, `/verify`, `cli-auth`)** | All repos | **HIGH** | Supabase Auth; Turnstile on web signup & device approve; `getSafeNextPath` open-redirect guard; CLI `slow_down`/`429` backoff; `/auth/v1/logout` revocation added across Android, CLI, and Desktop on 2026-12-16 | Open: No Turnstile on email sign-in (`app.js:215`); no end-user MFA/TOTP; CLI `--token` leaks to shell history/`ps`. |
| 5 | **Admin Panel (`admin-panel/api/*` & `mobile-admin`)** | `openmi-website`, `Openmi-Android` | **HIGH** | Web: 12h `HttpOnly; SameSite=Strict; Secure` HMAC cookie, optional TOTP MFA, server-side revocation via Upstash, 5-fail/15m IP lockout on `POST /api/auth` **and** header auth (failing closed when Upstash is unconfigured), CSP/HSTS, `X-Frame-Options: DENY`, `noindex`, `settings.js` & `diagnostics.js` SSRF IP blocklists. Android: JWT + role/email/timing-safe passphrase + audit log. | **[HISTORICAL — FIXED]** Header-auth lockout bypass, missing CSP/HSTS, and `diagnostics.js` SSRF gap are closed. Open: single shared `ADMIN_PASSPHRASE` (no per-admin accounts); Android `mobile-admin` has no passphrase rate limit. |
| 6 | **API / Edge Functions (`payments`, `quick-login`, `account-delete`, `track`)** | `openmi-website`, `Openmi-Android` | **HIGH** | Explicit `verifyAuthenticatedUser()` JWT checks; payload/size caps; fail-closed Upstash rate limits; `published_sites` moderation trigger; fail-closed `SOCIABUZZ_WEBHOOK_TOKEN` (verified 2026-12-16) | **[HISTORICAL — REMOVED]** `builder-chat`, `builder-publish`, and `composio-supabase` were removed from `openmi-website`. |
| 7 | **[HISTORICAL — FIXED 2026-12-16]** **Main Website Security Headers (`www.openmi.space`)** | `openmi-website` | **HIGH** *(historical)* | `vercel.json` & `admin-panel/vercel.json` enforce HSTS, CSP, `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy` *(historical `middleware.ts` removed with web builder)* | **Closed (fixed).** |
| 8 | **[HISTORICAL — FIXED 2026-12-16]** **Android Agent Shell & File Tools (`run_command`, `resolvePath`, `web_fetch`)** | `Openmi-Android` | **HIGH** *(historical)* | `resolveAllowedPath()` confinement, risky `run_command` confirmation, `cleartextTrafficPermitted="false"` verified on 2026-12-16 | Verify `web_fetch` SSRF/streaming cap on Android. |
| 9 | **CLI Agent Shell, Prompt Injection & `web_fetch`** | `Openmi-cli` | **HIGH** | `PathGuard` + `O_NOFOLLOW`, workspace trust gate for `.openmi/settings.json` hooks & MCP (`env_clear()`), `PermissionMode::Ask` default, `.env`/`.ssh` read guards, `web_fetch` redirect SSRF + DNS pinning (all fixed 2026-12-16) | Open: `OPENMI.md`/skills load without trust check; `spawn_agent` drops hooks; Windows Job Objects unimplemented. |
| 10 | **CLI & Android Self-Updaters / Installers** | `Openmi-cli`, `Openmi-Android` | **HIGH** | HTTPS downloads; CLI opt-in auto-update + GitHub host pinning + fail-closed `SHA256SUMS.txt` (2026-12-16); Android fail-closed APK & rootfs SHA-256 verification (2026-12-16) | Open: CLI updater/installers still lack cryptographic signature verification (Ed25519/minisign/cosign). |
| 11 | **Contact / Public Forms (`/waitlist`, `/support`, `/try`)** | `openmi-website` | **MEDIUM** | Turnstile on `/waitlist`, `/try`; `/try` capped at 3 prompts / 1M tokens per 48h; `/support` is static links | **[HISTORICAL — REMOVED]** `advertise.html` was removed from `openmi-website`. Verify server-side Turnstile & rate limits on external `/waitlist` and `/repo-analyze` functions. |
| 12 | **File Uploads (Receipts)** | `openmi-website`, `Openmi-Android` | **MEDIUM** | Receipts: 5 MB cap + PNG/JPEG/WEBP/PDF allowlist + private bucket + 10m signed URLs | **[HISTORICAL — REMOVED]** Web builder publish uploads removed. Open: no antivirus/malware scanning on uploaded receipt PDFs/images; Android `SEND` intent auto-import confirmation. |
| 13 | **CLI Local Files & Terminal Output** | `Openmi-cli` | **MEDIUM** | `0600` atomic writes on Unix + Windows owner-only ACLs (2026-12-16) for `credentials.json` & `trusted_workspaces.json` | Open: Plaintext tokens (no OS keyring); `sessions/*.json` written with default umask and has no purge command; ANSI/OSC escape sequences not stripped in TUI/headless output. |

---

### `[ ]` 2. Who runs the penetration test, and when? *(Should be before launch, not after)*

- **Current Status:** **No independent external penetration test has been performed yet.**
- **What has been completed:** An internal white-box static code & architecture security audit across the repositories on **2026-12-11**, re-checked on **2026-12-16** and **2026-12-19** (documented in this file).
- **Required Before Launch:**
  1. Close remaining open issues listed below.
  2. Engage an authorized independent security tester (or structured OWASP Web + Mobile + CLI pen test) against a staging environment covering: `www.openmi.space`, `admin-panel`, Supabase Edge Functions & PostgREST RLS rules, `Openmi-Android` APK (OWASP MASVS), and `Openmi-cli` binary/installer.
  3. Re-test every finding until **0 Critical / 0 High / 0 Medium** issues remain open.

---

### `[ ]` 3. Can I see the result, and how many issues are still open?

**Remediation Progress (updated 2026-12-19):**

#### Fixed / Removed in `openmi-website` (Historical & Current)
- `[x]` **[HISTORICAL — REMOVED]** **Critical — Adsterra `srcdoc` iframe (`ads.js` / `guard.js`):** Sandboxed on 2026-12-11, then completely removed on 2026-12-16.
- `[x]` **[HISTORICAL — FIXED]** **High — Admin header passphrase lockout bypass (`admin-panel/api/_supabase.js` + `_upstash.js`):** `requireAdminAuth` enforces Upstash IP lockout + 350ms fail delay on header passphrase auth, and `reserveAdminLoginAttempt` fails closed (`503`) when Upstash is unconfigured.
- `[x]` **High — `published_sites` RLS self-unflagging blocked** (`supabase/migrations/20261211000002_security_hardening_rls.sql`, `20261217000001_preserve_published_site_takedowns.sql`): Added trigger forbidding non-`service_role` edits to moderation columns.
- `[x]` **[HISTORICAL — REMOVED]** **High — Web builder (`builder-chat`, `builder-publish`, `composio-supabase`, `middleware.ts`):** Removed from `openmi-website` on 2026-12-16.
- `[x]` **High — Security headers added** (`vercel.json` & `admin-panel/vercel.json`): Added HSTS, CSP, `X-Frame-Options`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`.
- `[x]` **Medium — SSRF, XSS & filter sanitization hardened**: Private/loopback IP SSRF checks in `admin-panel/api/diagnostics.js` and save-side URL validation in `admin-panel/api/settings.js`; PostgREST filter sanitization in `admin-panel/api/sites.js`; `https?://` check in `pay.js`. *(Historical: `advertise.html` and web builder SQL linter were removed.)*
- `[x]` **Compliance — Self-service deletion, Storage cleanup, global sign-out, Privacy Policy & CI**: `supabase/functions/account-delete/index.ts` (purging `receipts`, `published-sites`, `windows_waitlist`, and `cli_sponsors`), Danger Zone + "Sign out all devices" in `settings.html`/`settings.js`, Storage cleanup in `admin-panel/api/users.js`, and regional-law disclosures in `privacy.html`.

#### Fixed in Sibling Repos (Verified 2026-12-16)
- `[x]` **`Openmi-Android`:** OAuth PKCE S256 + `state`, Android Keystore AES-GCM `securePrefs` + `allowBackup="false"`, `cleartextTrafficPermitted="false"` (loopback-only), `resolveAllowedPath()` + risky `run_command` confirmation, fail-closed APK & Linux rootfs SHA-256 verification, fail-closed `SOCIABUZZ_WEBHOOK_TOKEN`, and `/auth/v1/logout` revocation.
- `[x]` **`Openmi-cli`:** `web_fetch` redirect SSRF + DNS pinning, `PermissionMode::Ask` default, opt-in boot auto-update (`OPENMI_AUTO_UPDATE=1`) with GitHub host pinning, Windows owner-only ACLs, `.env`/`.ssh` read guards, and `/auth/v1/logout` revocation.
- `[x]` **`Openmi-Desktop`:** OS keyring storage, Tauri minisign Ed25519 updater verification, strict CSP, `"ask"` default permission mode, and `/auth/v1/logout` revocation.

#### Still Open (Remaining Tracked Items + Pen Test)
- **Open High / Supply-Chain Items:**
  1. `Openmi-cli` — Cryptographic signature verification (Ed25519/minisign/cosign) for CLI release updater & installers (`cmd/update.rs`, `install.sh`, `install.ps1`).
  2. `Openmi-cli` — Workspace trust checks for `OPENMI.md`/skills and `PreToolUse`/`PostToolUse` hooks on `exec_spawn_agent`.
- **Open Medium / Operational Items:**
  - Web admin still uses a shared `ADMIN_PASSPHRASE` (no per-admin accounts); Android `mobile-admin` passphrase unthrottled; web email sign-in Turnstile; CLI `sessions/*.json` umask/purge & ANSI/OSC stripping; automated dependency audit workflows; independent external penetration test.

---

## 05 — LAUNCH CHECKLIST

*Do not tick a box until the underlying fixes are built, verified, and proven working.*

- `[ ]` **Security rules: built, and shown to me working**
  - *Remaining Blockers:* Sign CLI updates (Ed25519/minisign); add workspace trust checks for CLI `OPENMI.md`/skills & `spawn_agent` hooks; enable automated dependency audits. *(Historical web blockers — `ads.js`, `vercel.json` headers, admin header lockout bypass, `builder-chat`, Android Keystore/`allowBackup`/cleartext/`resolvePath`, CLI `web_fetch` SSRF — are closed.)*
- `[ ]` **Login rules: built, and tested with each type of account**
  - *Remaining Blockers:* Add Turnstile to web email sign-in; rate-limit Android `mobile-admin` passphrase; move web admin from a shared passphrase to per-admin accounts. *(Historical blockers — Android PKCE + `state`, `published_sites` RLS self-unflagging, `/auth/v1/logout` on Android/CLI/Desktop — are closed.)*
- `[ ]` **Data rules: built, including the deletion**
  - *Remaining Blockers:* Verify in-app account deletion in `Openmi-Android`; add CLI session purge command; confirm Supabase DB region & retention verification owner. *(Historical blockers — web self-service deletion, Storage cleanup, and `ads.js`/Composio removal — are closed.)*
- `[ ]` **Threat map: penetration tested, with zero open issues**
  - *Blockers:* Close remaining open items above, then run and pass an authorized external penetration test across Web, Edge Functions/RLS, Admin Panel, Android APK, and CLI with **0 open issues**.

---

## Recommended Pre-Launch Execution Order

1. **Phase 1 — P0 Critical Fixes (Completed — Historical):**
   - `[x]` `ads.js` removed (previously sandboxed); `advertise.html`, `middleware.ts`, and web builder (`builder-chat`, `builder-publish`, `composio-supabase`) removed.
   - `[x]` `published_sites` RLS moderation trigger enforced.
   - `[x]` Fail-closed `SOCIABUZZ_WEBHOOK_TOKEN` verified in `payments/index.ts`.
   - `[x]` Admin header-auth lockout bypass closed and Upstash lockout made fail-closed in `admin-panel/api/_supabase.js` & `_upstash.js`.
   - `[x]` Android OAuth PKCE + `state`, Keystore `securePrefs`, and `android:allowBackup="false"` verified.
2. **Phase 2 — P1 High Hardening (Mostly Completed):**
   - `[x]` CSP, HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` added to `vercel.json` & `admin-panel/vercel.json`.
   - `[x]` Android `network_security_config.xml` cleartext restricted to loopback and `resolveAllowedPath()` confined to workspace.
   - `[x]` CLI `web_fetch` redirect DNS SSRF & IP pinning fixed; `PermissionMode::Ask` default enabled.
   - `[ ]` Add Ed25519/minisign signature verification to CLI updater/installers and require workspace trust before loading `OPENMI.md`/skills.
3. **Phase 3 — P2 Data & Privacy Compliance:**
   - `[x]` Self-service web account deletion (`account-delete`) with Storage (`receipts`, `published-sites`) and waitlist/sponsor cleanup.
   - `[x]` Regional privacy law disclosures added to `privacy.html`.
   - `[ ]` Verify Android in-app deletion, add CLI session purge, and enable automated `npm audit` / `cargo audit` CI checks.
4. **Phase 4 — P3 Penetration Test & Final Sign-Off:**
   - `[ ]` Run external penetration test against staging → verify 0 open issues → tick all 4 Launch Checklist boxes.
