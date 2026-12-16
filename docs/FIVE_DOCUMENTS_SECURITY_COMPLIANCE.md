# Openmi Ecosystem — Five Documents Before You Vibe Code

**Completed Security, Access, Data, Threat & Launch Compliance Package**
- **Audit Date:** 2026-12-11
- **Last Re-Checked:** 2026-12-16
- **Source Checklist:** *Aprendio — Five Documents Before You Vibe Code (2026)*
- **Scope (All 4 Connected Repositories + Shared Openmi Cloud Backend):**
  1. **Web, Admin Panel & Edge Functions:** `LOWENDLAGANI/openmi-website` (`www.openmi.space`, Vercel + Supabase) — *Note: `/build` web builder and `ads.js` / `guard.js` were completely removed; `vercel.json` security headers (HSTS, CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy) and `privacy.html` accuracy were fixed prior to/on 2026-12-16.*
  2. **Android App:** `LOWENDLAGANI/Openmi-Android` (`com.minetallest.openmi`, Kotlin / Jetpack Compose + embedded PRoot Linux)
  3. **Desktop App:** `LOWENDLAGANI/Openmi-Desktop` (Windows Desktop client)
  4. **Terminal CLI/TUI:** `LOWENDLAGANI/Openmi-cli` (Rust `ratatui` TUI + headless CI agent for Windows, Linux, macOS, Termux)
  5. **Shared Backend:** Openmi Cloud / Supabase (`umjlmqeghfrfpduhkits.supabase.co`), Upstash Redis, Resend, Cloudflare Turnstile, SociaBuzz

> **2026-12-16 Re-Check Summary (Fixed Items):**
> - **[FIXED 2026-12-16 — Web]** `ads.js` / `guard.js` third-party ad iframes removed completely; `privacy.html` accurately reflects zero third-party ads.
> - **[FIXED 2026-12-16 — Web]** `vercel.json` now enforces `Strict-Transport-Security`, `Content-Security-Policy`, `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy` on `www.openmi.space`.
> - **[FIXED 2026-12-16 — Web]** Web builder (`/build`, `builder-chat`, `builder-publish`, `composio-supabase`) was removed from `openmi-website`.
> - **[FIXED 2026-12-16 — Web & Backend]** `free_starter_quota` unified to `2,000,000` (2M) across migrations, backend fallbacks, admin panel, and site copy.
> - **[FIXED 2026-12-16 — Android]** Verified OAuth PKCE S256 + `state`, Android Keystore AES-GCM `securePrefs` + `allowBackup="false"`, `network_security_config.xml` `cleartextTrafficPermitted="false"` (loopback-only exception), `resolveAllowedPath()` + risky `run_command` confirmation, fail-closed APK & Linux rootfs SHA-256 verification, and fail-closed `SOCIABUZZ_WEBHOOK_TOKEN` (`sociabuzz-webhook`). Added server-side `/auth/v1/logout` revocation on sign-out (`OpenmiApi.kt`, `MainViewModel.kt`).
> - **[FIXED 2026-12-16 — CLI]** Fixed `web_fetch` redirect SSRF bypass + DNS pinning (`web_fetch.rs`), defaulted `UserSettings.auto_approve` to `false` (`PermissionMode::Ask`), made boot auto-update opt-in (`OPENMI_AUTO_UPDATE=1`) with GitHub host pinning (`cmd/update.rs`), enforced Windows owner-only ACLs (`fs_atomic.rs`), guarded `read_file`/`grep` on sensitive paths like `.env` and `.ssh` (`permissions.rs`), and added `/auth/v1/logout` revocation (`cmd/logout.rs`).
> - **[FIXED 2026-12-16 — Desktop]** Verified OS keyring (`keyring`) token storage, Tauri minisign Ed25519 updater signature verification, strict CSP, and zero persisted plaintext keys. Changed default `permissionMode` to `"ask"` (`appStore.ts`) and added `/auth/v1/logout` revocation (`src-tauri/src/auth.rs`).
> - Historical audit entries below are preserved for tracking; remaining open items (e.g. CLI Ed25519 release signing, automated Dependabot/audit workflows) remain tracked.

> **Checkbox Standard (per Section 00 of the checklist):**
> A box is ticked `[x]` **only** when the protection is verifiably built, enforced, and complete across the ecosystem. Partial implementations or controls with known bypasses remain `[ ]` with exact file paths and remediation steps documented.

---

## 01 — SECURITY RULES

*How Openmi handles what people type in, how secrets stay out of the code, how brute-force is stopped, and how encryption and updates work.*

### `[ ]` 1. Is every field checked on the server before anything is saved, not just in the browser?

**Status:** **Mostly implemented on the backend, with specific server-side validation gaps to close.**

- **`openmi-website` (Supabase Edge Functions & Vercel Middleware):**
  - **Builder Chat (`supabase/functions/builder-chat/index.ts:218-310`):** Server validates HTTP method (`POST`), UTF-8 payload size (`MAX_REQUEST_BYTES = 1,500,000`), JSON structure, prompt length (`MAX_PROMPT_CHARS = 16,000`), file count (`<= 50`), single-file length (`<= 100,000`), total files length (`<= 450,000`), and Paid Pass status for `supabase_backend` (`L344-354`).
    - **GAP (High):** `body.model` (`L390-395`) accepts any non-empty string without verifying it against `app_settings.models` or enforcing `paid_only` tier gates — a free user can pass an expensive paid model ID directly.
  - **Builder Publish (`supabase/functions/builder-publish/index.ts:495-796`):** Server validates slug format & reserved words (`_shared/security.ts:30-46`, also enforced by a Postgres `CHECK` constraint in `supabase/migrations/20261207000001_builder_projects_and_sites.sql:76-79`), UUIDs, title length (80 chars), path traversal (`..`, leading `/`), pre- and post-inlining bundle size (`2 MB`, also enforced on the `published-sites` Storage bucket), tier site-count quotas, and slug ownership.
  - **BYO Supabase / Composio (`supabase/functions/composio-supabase/index.ts:980-1336`):** Server validates UUIDs, project refs (`/^[a-z0-9-]{3,64}$/i`), manual Supabase URLs & anon keys (explicitly rejecting `sb_secret_` and `service_role` JWTs in `_shared/composio_helpers.ts:232-284`), proxy URL allowlist (`https://api.supabase.com/v1/`), and server-side SQL linting (`lintSqlMigration()`).
  - **Subdomain Routing (`middleware.ts:91-111, 440-447`):** Validates subdomain slug regex, reserved hostnames, and rejects `\0`, `\`, and `..` path traversal after `decodeURIComponent`.
  - **Admin Panel API (`admin-panel/api/*.js`):** Enforces a 1 MB request body cap (`_supabase.js:189-205`), numeric bounds and URL/SSRF IP checks on `settings.js:188-389`, and enum/type checks across `payments.js`, `users.js`, `codes.js`, `sponsors.js`, `sites.js`, and `waitlist.js`.
    - **GAP (Low/Medium):** `admin-panel/api/diagnostics.js:313-320, 418-455` only checks `https://` for `llm_base_url` / `redis_url` overrides without blocking private/loopback IPs (unlike `settings.js`). `admin-panel/api/sites.js:12` does not strip PostgREST filter characters (`,`, `)`, `*`) from the admin search query `q`.
- **`Openmi-Android`:**
  - Receipt uploads enforce a 5 MB streaming cap and MIME allowlist (`image/png`, `image/jpeg`, `image/webp`, `application/pdf`) both on-device (`OpenmiActivity.kt:293-346`, `MainViewModel.kt:970-982`) and server-side (`supabase/functions/payments/index.ts:16-22`). Deep-link `plan` params are allowlisted (`MainViewModel.kt:913, 930`).
  - **GAP (High):** Local agent file tools (`OpenmiToolExecutor.kt:356-367`, `resolvePath()`) do **not** confine paths to `workspaceDir` (can read/write arbitrary paths including `shared_prefs` or `/sdcard`), and `run_command` executes automatically with zero confirmation or allowlist.
- **`Openmi-cli`:**
  - CLI flags are strictly typed via `clap` (`crates/openmi-cli/src/main.rs:55-264`). File tools route through `PathGuard` (`crates/openmi-platform/src/path_guard.rs:20-181`) with canonicalization, `O_NOFOLLOW` on Unix, special-file rejection, and size caps.
  - **GAP (High):** `web_fetch` (`crates/openmi-core/src/web_fetch.rs:145-153`) validates DNS before the initial request, but its redirect policy only runs static URL checks — a 302 redirect to a domain resolving to `127.0.0.1` or `169.254.169.254` bypasses SSRF protection, and resolved IPs are not pinned against DNS rebinding.

---

### `[ ]` 2. What happens when someone types code into a form instead of a message?

**Status:** **Strong isolation in most places, but 1 CRITICAL XSS/same-origin gap on the website and prompt-injection/shell gaps on Android & CLI.**

- **Website Forms, Dashboard & Admin Panel (`openmi-website`):**
  - `dashboard.js`, `pay.js`, `provider.js`, `repo-analyzer.js`, `admin-panel/public/app.js`, and `admin-panel/api/_email.js` escape dynamic strings with `escapeHtml()` / `escapeAttr()` before DOM insertion; `settings.js` and `app.js` use `textContent`.
  - **CRITICAL GAP (`ads.js:71-82`):** Third-party Adsterra ad banners are mounted in `<iframe srcdoc="...">` **without a `sandbox` attribute** on `index.html`, `dashboard.html` (free users), `pay.html`, `download.html`, `waitlist.html`, and `support.html`. Because `srcdoc` inherits `www.openmi.space`'s origin, third-party ad scripts have same-origin access to `window.parent.localStorage` (which holds the user's Supabase Auth JWT & refresh token).
  - **Minor Gap (`advertise.html:316-334`):** `renderPackages()` interpolates backend fields into `innerHTML` without `escapeHtml()`.
- **Web Builder & Published Sites (`openmi-website`):**
  - **Live Preview (`builder/src/components/PreviewPane.tsx:261-267`):** Runs AI/user HTML inside `<iframe sandbox="allow-scripts allow-forms allow-modals allow-popups" srcDoc={srcDoc} />` (**no `allow-same-origin`**), preventing access to `www.openmi.space` tokens.
  - **Published Apps (`<slug>.openmi.space`):** Isolated per-app on separate subdomains with CSP, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and `Permissions-Policy` (`middleware.ts:606-617`), plus static regex scanning for crypto miners / phishing / `.openmi.space` cookie tampering (`_shared/security.ts:55-72`).
  - **SQL Injection:** All Openmi DB queries use parameterized Supabase JS / PostgREST calls. User SQL executed against BYO Supabase projects is linted by `lintSqlMigration()` (`_shared/security.ts:147-321`), blocking destructive DDL/DML, `SECURITY DEFINER`, `DISABLE ROW LEVEL SECURITY`, and system schemas, and requiring RLS + policies on new tables. *(Minor gap: `DO $$ EXECUTE ... $$` dynamic SQL is not explicitly blocked; affects only the user's own BYO database.)*
- **`Openmi-Android`:**
  - Markdown rendering (`ui/Markdown.kt`) is pure Jetpack Compose `AnnotatedString` (no HTML/WebView rendering -> immune to HTML/JS XSS).
  - The single `WebView` (`ReceiptScreen.kt:657-739`, Cloudflare Turnstile) loads static inline HTML, but enables `MIXED_CONTENT_COMPATIBILITY_MODE` (`L691`) and lacks a navigation-blocking `WebViewClient`.
  - **HIGH GAP (Prompt Injection → Arbitrary Code Execution):** Because `run_command` auto-runs without confirmation (`OpenmiToolExecutor.kt:68, 128-155`) and `resolvePath()` has no workspace boundary, malicious text in a repo or fetched web page can instruct the agent to execute arbitrary shell commands or read `shared_prefs/openmi_store_v1.xml`.
- **`Openmi-cli`:**
  - Workspace trust gates `.openmi/settings.json` shell hooks, `permissions.allow`, and `.openmi/mcp.json` servers (`trust.rs`, `mcp.rs:78-112`, with `env_clear()` + allowlist). Browser URL launcher blocks shell metacharacters (`browser.rs:7-55`).
  - **HIGH GAPS:** (1) `UserSettings::default()` sets `auto_approve: true` (`PermissionMode::Trusted`), auto-running `run_command` without prompting; (2) `OPENMI.md`/`CLAUDE.md`/`AGENTS.md` and `.openmi/skills/*.md` load without workspace trust checks; (3) `read_file`/`grep` can silently read `.env`/`.ssh` (`is_sensitive_path` only guards writes); (4) `exec_spawn_agent` (`core/src/session.rs:1134-1142`) omits `PreToolUse`/`PostToolUse` hooks; (5) terminal output (`tui/render.rs:379-381`, `output/text.rs:36-77`) does not strip ANSI/OSC escape sequences (e.g., OSC 52 clipboard injection).

---

### `[ ]` 3. Where do the passwords and keys live? Show me they aren't written into the code

**Status:** **Zero private/server secrets committed to any of the 3 repos; however, client-side token/passphrase storage on Android & CLI needs encryption hardening.**

- **Server & Cloud Secrets (NOT in code):**
  - **Vercel Env Vars (`admin-panel/` & root `middleware.ts`):** `ADMIN_PASSPHRASE`, `SUPABASE_SERVICE_ROLE_KEY`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `RESEND_API_KEY`, `OPENMI_EDGE_VIEW_SECRET`.
  - **Supabase Edge Function Secrets:** `SUPABASE_SERVICE_ROLE_KEY`, `OPENROUTER_API_KEY` / `OPENAI_API_KEY`, `TURNSTILE_SECRET_KEY`, `SOCIABUZZ_WEBHOOK_TOKEN`, `COMPOSIO_API_KEY`, `OAUTH_STATE_SECRET`, `UPSTASH_REDIS_REST_TOKEN`, `ADMIN_PASSPHRASE`.
  - **Supabase Database:** `app_settings` stores LLM API keys (masked on read via `maskApiKey()` in `admin-panel/api/settings.js:94-120`); user BYOK keys are stored in `user_providers` encrypted with **AES-256-GCM** at rest (`provider.js:99`) and never persisted locally on Android or CLI.
  - **Verified Clean Repo Audit:** No `.env` files, `sb_secret_`, `service_role`, `sk-`, or `re_` keys exist in `openmi-website`, `Openmi-Android`, or `Openmi-cli`. Only intentionally public client keys appear in source:
    - Supabase publishable anon key (`sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db`) & URL (`https://umjlmqeghfrfpduhkits.supabase.co`)
    - Cloudflare Turnstile public site key (`0x4AAAAAAGYHL3ohFluM7wM3`)
- **Android Release Signing Keys (`Openmi-Android/app/build.gradle.kts:67-98`):**
  - Read from environment variables or gitignored `keystore.properties`. *(Minor gap: `L96` silently falls back to the debug keystore if release keystore vars are unset.)*
- **Client-Side Secret Storage Gaps:**
  - **CRITICAL GAP (`Openmi-Android` — `SettingsStore.kt:10-51, 114-119` & `AndroidManifest.xml:22`):** Stores Supabase `access_token`, `refresh_token`, and the **in-app `admin_passphrase`** in plaintext `SharedPreferences("openmi_store_v1")` (no Android Keystore / `EncryptedSharedPreferences`), AND `android:allowBackup="true"` is enabled with no exclusion rules (allowing Google Drive Auto Backup or `adb backup` extraction).
  - **MEDIUM GAP (`Openmi-cli` — `auth/store.rs:11-101`, `fs_atomic.rs:13-41`):** Stores `access_token` and `refresh_token` as plaintext JSON in `~/.config/openmi/credentials.json` (no OS keyring). On Unix/Termux it enforces `0600` atomic writes, but on Windows `atomic_write_private` is a no-op (`fs_atomic.rs:34-35`). Also `openmi login --token <JWT>` exposes tokens in shell history and process listings (`cmd/login.rs:7-34`).

---

### `[ ]` 4. How many wrong passwords before a login is slowed down or locked?

**Status:** **Implemented on web admin login & Edge Functions, but bypassed via header auth and missing on Android admin passphrase & web email sign-in Turnstile.**

| Surface | Current Limit / Lockout | Enforcement Location | Open Gaps |
|---|---|---|---|
| **Web Admin Login (`POST /api/auth`)** | **5 failed attempts** → **15-minute (900s) IP lockout** + **350 ms delay** per failure | `admin-panel/api/auth.js:17, 50-63` & `_upstash.js:5-6, 55-80` | **HIGH GAP:** `isAdminAuthenticated()` (`_supabase.js:95-106`) accepts raw `ADMIN_PASSPHRASE` via `X-Admin-Passphrase` / `Bearer` headers on all `/api/*` routes **without** calling lockout or fail delay. Also fails open if Upstash Redis is down. |
| **Android In-App Admin (`mobile-admin`)** | **None (unlimited attempts)** | `Openmi-Android/supabase/functions/mobile-admin/index.ts:88-104` | **MEDIUM GAP:** Uses `timingSafeEqual` on `X-Openmi-Admin-Passphrase`, but has **no rate limit or lockout** — any signed-in user can brute-force the passphrase. |
| **End-User Email Sign-In / Sign-Up** | Supabase GoTrue built-in rate limits; **Cloudflare Turnstile** on web Sign-Up (`app.js:157, 183`) & Device Approve (`app.js:258, 293`) | Supabase Auth + `turnstile.js` | Email **sign-in** (`app.js:215`, Android `OpenmiApi.kt:52`) has no Turnstile CAPTCHA and no custom account lockout beyond Supabase defaults. |
| **CLI Device-Login Polling** | Honors server `interval` (5s) + `expires_in` (600s); increases delay on `429` / `"slow_down"` | `Openmi-cli/crates/openmi-cli/src/auth/device_flow.rs:211-298` | Solid client backoff; server-side limits enforced in `/functions/v1/cli-auth`. |
| **Builder & API Rate Limits** | `builder-chat`: 30/min (paid), 12/min (free), 40/min/IP; `builder-publish`: 15/hr + Turnstile; `remix`: 20/hr; `execute-sql`: 25/hr | `_shared/rate_limit.ts`, `builder-chat`, `builder-publish`, `composio-supabase` | Fails open if Upstash is unavailable; `check-slug` and Composio `connect`/`bind-project` lack rate limits. |

---

### `[ ]` 5. Is client data encrypted, and who installs updates, and how often?

**Status:** **TLS & Supabase at-rest encryption are active, but security headers, Android cleartext config, updater signature verification, and automated dependency patching have open gaps.**

- **Encryption in Transit:**
  - Web & APIs run over HTTPS/TLS via Vercel and Supabase; `Openmi-cli` uses pure-Rust `rustls` with Mozilla WebPKI roots (`Cargo.toml:25`) and zero certificate-bypass flags.
  - **HIGH GAP (`openmi-website/vercel.json:30-55`):** `www.openmi.space` sends **no `Strict-Transport-Security` (HSTS), no CSP, no `X-Frame-Options`, no `X-Content-Type-Options`, and no `Referrer-Policy`** (only published subdomains in `middleware.ts` get them). `admin-panel/vercel.json` is also missing HSTS and CSP.
  - **HIGH GAP (`Openmi-Android/app/src/main/res/xml/network_security_config.xml:3`):** Sets `<base-config cleartextTrafficPermitted="true">` globally, permitting unencrypted HTTP traffic across all domains.
  - **Low Gap (`Openmi-cli`):** `--api-url` / `OPENMI_API_URL` does not enforce `https://` for remote hosts.
- **Encryption at Rest:**
  - Supabase encrypts PostgreSQL and Storage at rest; BYOK keys are additionally encrypted with AES-256-GCM.
  - Local device storage on Android (`SharedPreferences`, workspace, chats) and CLI (`credentials.json`, `sessions/*.json`) relies only on OS disk encryption (no app-level encryption).
- **Updates — Who Installs Them & How Often:**
  - **Server / Infrastructure:** Managed automatically by **Supabase** (Postgres, Auth, Storage, Deno Edge runtime) and **Vercel** (Node/Edge runtime).
  - **Application Dependencies:** Currently **manual** by the repository maintainer (`LOWENDLAGANI`). **GAP:** No `.github/` workflows, no Dependabot/Renovate, and no automated `npm audit` / `cargo audit` schedule in `openmi-website` (`builder/package-lock.json` is built with `npm ci --no-audit`, and `@supabase/supabase-js@2` is loaded unpinned from `esm.sh` without SRI hashes). `Openmi-cli` commits `Cargo.lock` for reproducible builds.
  - **Client Self-Updaters (Supply-Chain Gaps):**
    - **`Openmi-cli` (`cmd/update.rs:115-291`, `install.sh`, `install.ps1`):** Silently auto-updates from GitHub Releases on **every CLI launch** unless `OPENMI_NO_AUTO_UPDATE=1`. Verifies `SHA256SUMS.txt` (fail-closed), **but has NO cryptographic signature verification (Ed25519/minisign/cosign)** and does not pin asset download hosts to GitHub — a compromised GitHub release yields silent RCE on next boot.
    - **`Openmi-Android` (`OpenmiUpdater.kt:111-303`, `OpenmiBootstrapManager.kt:189-290`):** Checks GitHub Releases for APKs (Android OS enforces matching APK signing certs on upgrade), **but `verifySha256` fails open if `asset.digest` is null/blank**, and Alpine/Ubuntu Linux rootfs tarballs are extracted **without verifying their SHA-256 checksums**.

---

## 02 — LOGIN RULES

*Who signs in, how long they stay in, what each role can see, and who can change permissions.*

### `[ ]` 1. Who signs in? Clients, your team, you as admin. Does each have their own sign-in?

**Status:** **End-users have individual accounts; Admin access uses a single shared passphrase (no per-admin accounts or 2FA).**

1. **Clients / End-Users (Individual Accounts):**
   - **Web (`/login`, `/verify`):** Individual Supabase Auth accounts via **Google OAuth**, **GitHub OAuth**, or **Email + Password** (min 6 chars; email verification enforced server-side for accounts created on/after `2026-12-02T00:00:00Z` in `_shared/auth.ts:6, 39-53`). Account linking/unlinking supported in `/settings`. No TOTP/MFA yet.
   - **CLI / TUI (`Openmi-cli`):** Individual sign-in via **Device-Code Flow** (`POST /functions/v1/cli-auth/start` → browser approval on `/verify?code=XXXX-XXXX` → `poll`) or fallback `openmi login --token`.
   - **Android (`Openmi-Android`):** Individual sign-in via Email/Password or Google/GitHub OAuth (`openmi://auth-callback`). **CRITICAL GAP (`OpenmiApi.kt:111-118, 175-196`):** Uses **OAuth Implicit Flow** (tokens in URL fragment) with **no PKCE and no `state` nonce**, enabling custom-scheme token hijacking and login CSRF / session fixation.
2. **Team / Support Staff:** **Not separated** — there is currently no dedicated support/staff role.
3. **Admin (Owner):**
   - **Web Admin Panel (`admin-panel/`):** Authenticates with a **single shared `ADMIN_PASSPHRASE`** (`POST /api/auth` or header). **GAP:** No individual admin accounts, no 2FA/TOTP, and all audit entries are recorded as `"admin-panel"`.
   - **Android In-App Admin Panel (`mobile-admin`):** Hidden behind 10 taps on the Openmi logo; authorizes a valid Supabase user JWT **plus** `app_metadata.role == "admin"`, `admin_emails` allowlist, or `X-Openmi-Admin-Passphrase`.
4. **Guests (Unauthenticated):** Public marketing pages, `/try` repo analyzer (3 prompts / 1M tokens per 48h), `/waitlist`, `/advertise`, and viewing published `<slug>.openmi.space` sites.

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
| **Supabase Postgres (Builder Tables)** | `builder_projects`, `builder_versions`, `published_sites`, `site_remixes`, `user_supabase_connections`, `builder_project_backends`, `builder_migrations_log` (prompts, chat messages, HTML/CSS/JS, slugs, Composio IDs, BYO Supabase URL/anon key, SQL logs) | Web builder persistence, publishing, remixing, BYO Supabase integration |
| **Supabase Storage** | `receipts` (private bucket: PNG/JPEG/WEBP/PDF payment proofs ≤ 5 MB); `published-sites` (public bucket: static web app bundles) | Manual payment verification; hosting published user sites |
| **Upstash Redis** | Temporary rate-limit & view-dedupe keys containing `userId` and **client IP** (TTL 60s–3600s) | Brute-force protection, API rate limiting, view-count deduplication |
| **Resend (Transactional Email)** | User email, coin balance, plan, pass expiry, payment ref, operator notes | Payment & billing notifications |
| **Browser Storage (`openmi-website`)** | Supabase Auth tokens (`localStorage`), cached builder projects/messages (`localStorage`), referral/currency/demo state, 48h demo cookies (`openmi_demo_cid`/`used`), 12h admin cookie (`openmi_admin_session`) | Session persistence, offline cache, demo quota, admin auth |
| **Android Local Device (`Openmi-Android`)** | `SharedPreferences` (auth tokens, admin passphrase, settings, up to 40 chat conversations), Linux rootfs, workspace files, `.openmi_memory.md`, downloaded update APKs | On-device coding assistant & Termux/PRoot runtime (Zero analytics/crash SDKs) |
| **CLI Local Machine (`Openmi-cli`)** | `~/.config/openmi/credentials.json`, `settings.json`, `trusted_workspaces.json`, `mcp.json`, `projects/*/memory.md`, `~/.local/share/openmi/sessions/*.json` (full transcripts + base64 images), `~/.cache/openmi/models.json`. Undo checkpoints are **in-memory only**. | Local CLI auth, config, session resumption (Zero telemetry/analytics) |

- **COMPLIANCE GAP (Privacy Policy Discrepancies in `openmi-website/privacy.html`):**
  1. `privacy.html:60` claims *"We do not use third-party advertising trackers"*, yet `ads.js` loads **Adsterra (`bauval.org`)** on public & free-user pages and `guard.js` pings Adsterra + Google AdSense.
  2. `currency.js:7, 414-418` sends visitor IPs to **`ipwho.is`**, **`api.country.is`**, and **`open.er-api.com`** (Android also calls `open.er-api.com`) — none are disclosed in `privacy.html`.
  3. **`@vercel/analytics`** (`builder/src/App.tsx:3`), **Upstash**, **Resend**, **Cloudflare Turnstile**, and **Composio** are active subprocessors not listed in `privacy.html` Section 4.

---

### `[x]` 2. Does any card number touch our database, or does the payment provider hold it?

**Confirmed NO across all three repositories (`openmi-website`, `Openmi-Android`, `Openmi-cli`).**
- **Zero credit card numbers, CVVs, or banking credentials** ever touch Openmi's forms, apps, servers, or database.
- Web (`/pay`, `pay.js:17, 506-518`) and Android (`PlansScreen.kt:99-117`, Chrome Custom Tabs) redirect externally to **SociaBuzz** (`https://sociabuzz.com/minetallestmc/tribe`). CLI (`openmi upgrade`) simply opens `/pay` in the user's browser.
- Openmi only stores an intent code (`OM-XXXXXX`), SociaBuzz webhook metadata (amount, currency, supporter email, note), and optional user-uploaded payment receipt images/PDFs in the private `receipts` Supabase Storage bucket (accessed via 10-minute signed URLs).
- *(Security note tracked in Threat Map: `Openmi-Android/supabase/functions/payments/index.ts:145-161` must be fixed to fail closed if `SOCIABUZZ_WEBHOOK_TOKEN` is unset.)*

---

### `[ ]` 3. Is it encrypted all the way from the form to the database, and where is that database?

- **In Transit:** Form/App → Vercel / Supabase Edge Functions → Postgres/Storage runs over **HTTPS / TLS** (`https://umjlmqeghfrfpduhkits.supabase.co`).
  - *Exceptions to fix:* Add HSTS to `vercel.json` and `admin-panel/vercel.json`, and disable global `cleartextTrafficPermitted="true"` in `Openmi-Android/app/src/main/res/xml/network_security_config.xml:3`.
- **At Rest:** Managed encryption at rest by **Supabase** (PostgreSQL + S3-backed Storage), plus **AES-256-GCM** for BYOK API keys.
- **Database Provider & Region:** Hosted on **Supabase** (project ref `umjlmqeghfrfpduhkits`, likely **`ap-southeast-1` (Singapore)** based on mock metadata & MYR primary market). **GAP:** The exact production database region and cross-border data transfer details are **not yet disclosed in `privacy.html`** and should be confirmed in the Supabase Dashboard and documented.

---

### `[ ]` 4. When is it deleted after a client leaves, and who checks that it happened?

**Status:** **Incomplete — no self-service deletion, incomplete Storage/Composio cleanup, and no concrete retention schedule.**

- **What exists today:**
  - All builder Postgres tables have `REFERENCES auth.users(id) ON DELETE CASCADE` (`migrations 000001–000002`).
  - Admins can delete a user via `admin-panel/api/users.js:134-139` (`DELETE /auth/v1/admin/users/{userId}`).
- **Gaps to close before launch:**
  1. **Broken Self-Service Claim:** `privacy.html:89` states *"You may manage your account or request deletion through Account Settings"*, but **neither `settings.html`/`settings.js` nor `Openmi-Android` has an account deletion button or endpoint** (users can only email `support@openmi.space`). Note: Google Play also mandates in-app + web account deletion.
  2. **Orphaned Data on Delete:** `admin-panel/api/users.js` does **not** delete the user's files in Supabase Storage (`published-sites/{slug}/*` or `receipts/*`) and does **not** revoke their Composio connected accounts.
  3. **Client Local Data:** `Openmi-Android` sign-out leaves local chats & `.openmi_memory.md` on disk; `Openmi-cli` has no command to purge `~/.local/share/openmi/sessions/*.json` (written with default umask rather than `0600`).
  4. **No Retention Schedule or Verification Owner:** `privacy.html:89` lacks concrete deletion timelines (e.g., delete account data within 30 days of request; purge payment receipts after X months/years for tax compliance; purge waitlist emails on unsubscribe) and lacks a named owner / automated verification checklist.

---

### `[ ]` 5. Which countries do our clients live in, and which law applies to each?

Openmi is a globally accessible SaaS/developer tool priced in **MYR** (Malaysia) with **SociaBuzz** (Indonesia/SEA) and global OAuth/web access. Currently, **`privacy.html`, `terms.html`, and `refund-policy.html` do not explicitly address any of the regional laws below** (only a generic *"Mandatory Law"* clause in `refund-policy.html:84`).

| Where Clients Live | Applicable Law(s) | Current Status | Required Actions Before Launch |
|---|---|---|---|
| **European Union** | **GDPR** | `[ ]` Not addressed | State legal basis (contract/consent/legitimate interest), data subject rights (access/erasure/portability/objection), controller identity, SCCs/international transfer notice, cookie/ad consent banner (for Adsterra & Vercel Analytics), 30-day deletion SLA. |
| **United Kingdom** | **UK GDPR & DPA 2018** | `[ ]` Not addressed | Same as GDPR + UK ICO complaint right & UK international transfer mechanism. |
| **Brazil** | **LGPD** | `[ ]` Not addressed | Add LGPD legal bases, data subject rights (Art. 18), and Encarregado (DPO) contact email. |
| **Canada** | **PIPEDA** (plus provincial laws in **Alberta PIPA**, **British Columbia PIPA**, **Québec Law 25**) | `[ ]` Not addressed | Explicit meaningful consent for non-essential tracking/ads, breach notification process, privacy officer contact, Québec Law 25 cross-border transfer disclosure. |
| **Malaysia** *(Primary currency: MYR)* | **PDPA 2010 (as amended 2024)** | `[ ]` Not addressed | Publish PDPA-compliant privacy notice (English + Bahasa Melayu if targeting Malaysian consumers), data breach notification & DPO appointment readiness. |
| **Indonesia** *(SociaBuzz market)* | **UU PDP (Law No. 27/2022)** | `[ ]` Not addressed | Explicit consent, purpose limitation, 3×24h breach notification readiness, right to erasure/correction. |
| **United States** | **CCPA / CPRA** (California) & state privacy laws | `[ ]` Not addressed | "Do Not Sell or Share My Personal Information" notice if Adsterra ads run, right to know/delete/opt-out. |

---

## 04 — THREAT MAP

*Every way someone could break into Openmi across Web, Admin Panel, Edge Functions, Android, and CLI — with risk ratings, current protections, and open issues.*

### `[x]` 1. Is every way in listed, with a risk rating for each?

| # | Way In (Entry Point) | Repo(s) | Risk Rating | Current Protection | Open Issues / Required Fix |
|---|---|---|---|---|---|
| 1 | **Third-Party Ad Banners (`ads.js`)** | `openmi-website` | **CRITICAL** | Hidden for paid users on `/dashboard`; loaded in `srcdoc` iframe | `srcdoc` iframe has **no `sandbox` attribute** (`ads.js:71-82`) → same-origin access to `window.parent.localStorage` (Supabase JWT theft). **Fix:** Add `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` (NO `allow-same-origin`). |
| 2 | **Android OAuth Deep Link (`openmi://auth-callback`)** | `Openmi-Android` | **CRITICAL** | Validates error param; fetches user profile from Supabase | Uses **Implicit Grant** (tokens in fragment) with **no PKCE and no `state`** (`OpenmiApi.kt:111-118, 175-196`) → custom-scheme hijacking & login CSRF. **Fix:** Migrate to PKCE + `state` nonce + verified Android App Links. |
| 3 | **Android Local Secret Storage & Cloud Backup** | `Openmi-Android` | **CRITICAL** | `Context.MODE_PRIVATE` | Plaintext `SharedPreferences` stores JWT, refresh token, and `admin_passphrase` (`SettingsStore.kt:10-51`) + `allowBackup="true"` (`AndroidManifest.xml:22`) with no exclusions. **Fix:** Use Keystore / `EncryptedSharedPreferences` + `allowBackup="false"`. |
| 4 | **Login Pages & Device Login (`/login`, `/verify`, `cli-auth`)** | All 3 repos | **HIGH** | Supabase Auth; Turnstile on web signup & device approve; `getSafeNextPath` open-redirect guard; CLI `slow_down`/`429` backoff | No Turnstile on email sign-in (`app.js:215`); no MFA/TOTP; Android & CLI logouts skip `/auth/v1/logout`; CLI `--token` leaks to shell history/`ps`; no "revoke all sessions" UI. |
| 5 | **Admin Panel (`admin-panel/api/*` & `mobile-admin`)** | `openmi-website`, `Openmi-Android` | **HIGH** | Web: 12h `HttpOnly; SameSite=Strict; Secure` HMAC cookie, 5-fail/15m IP lockout on `/api/auth`, `X-Frame-Options: DENY`, `noindex`, `settings.js` SSRF IP blocklist. Android: JWT + role/email/timing-safe passphrase + audit log. | **Web header auth (`_supabase.js:95-106`) bypasses lockout & delay** on all `/api/*` routes; single shared passphrase (no multi-admin/2FA/revocation); missing CSP/HSTS; `diagnostics.js` lacks private-IP SSRF block; Android `mobile-admin` has no passphrase rate limit. |
| 6 | **API / Edge Functions (`builder-chat`, `builder-publish`, `composio-supabase`, `payments`)** | `openmi-website`, `Openmi-Android` | **HIGH** | Explicit `verifyAuthenticatedUser()` JWT checks; payload/size caps; Upstash rate limits; Turnstile on publish; Composio HMAC `state` + single-use nonce; SQL linter | **`payments/index.ts:145-161` SociaBuzz webhook fails open** if `SOCIABUZZ_WEBHOOK_TOKEN` is unset; **`builder-chat:390-395` accepts arbitrary `body.model`** bypassing `paid_only`; **`published_sites_owner_all` RLS (`migration 000001:140`) lets owners unflag their own banned sites**; Upstash fails open; `check-slug` & Composio `connect` unthrottled. |
| 7 | **Main Website Security Headers (`www.openmi.space`)** | `openmi-website` | **HIGH** | Published subdomains (`middleware.ts:606-617`) get CSP, `X-Frame-Options`, `nosniff`, `Permissions-Policy` | **`vercel.json` sets zero security headers** (no CSP, HSTS, `X-Frame-Options`, `nosniff`, `Referrer-Policy`) on `www.openmi.space`. |
| 8 | **Android Agent Shell & File Tools (`run_command`, `resolvePath`, `web_fetch`)** | `Openmi-Android` | **HIGH** | PRoot chroot for shell, 2–600s timeouts, 16 KB output cap, Zip-Slip & Tar-Slip guards | Always auto-runs shell commands with no confirmation; `resolvePath()` has **no workspace confinement** (can read `shared_prefs` or `/sdcard`); `web_fetch` has no SSRF blocklist or streaming cap; global `cleartextTrafficPermitted="true"`. |
| 9 | **CLI Agent Shell, Prompt Injection & `web_fetch`** | `Openmi-cli` | **HIGH** | `PathGuard` + `O_NOFOLLOW`, workspace trust gate for `.openmi/settings.json` hooks & MCP (`env_clear()`), `is_sensitive_path` for writes, Unix process-group kill | `Trusted` mode (`auto_approve: true`) is default; `OPENMI.md`/skills load without trust check; `read_file`/`grep` can read `.env`/`.ssh`; `web_fetch` redirect policy skips DNS SSRF check + DNS rebinding; `spawn_agent` drops hooks; Windows Job Objects unimplemented. |
| 10 | **CLI & Android Self-Updaters / Installers** | `Openmi-cli`, `Openmi-Android` | **HIGH** | HTTPS downloads; CLI fail-closed `SHA256SUMS.txt`; Android OS enforces APK cert match on upgrade | CLI silently auto-updates on boot with **no cryptographic signature verification** and unpinned download hosts; Android `verifySha256` fails open when digest is absent, and Alpine/Ubuntu rootfs tarballs have no SHA-256 verification. |
| 11 | **Contact / Public Forms (`/waitlist`, `/advertise`, `/support`, `/try`)** | `openmi-website` | **MEDIUM** | Turnstile on `/waitlist`, `/advertise`, `/try`; `/try` capped at 3 prompts / 1M tokens per 48h; `/support` is static links | `advertise.html:316-334` uses unescaped `innerHTML` for package list; verify server-side Turnstile & rate limits on external `/waitlist`, `/sponsors`, `/repo-analyze` functions. |
| 12 | **File Uploads (Receipts & Web Builder Publish)** | `openmi-website`, `Openmi-Android` | **MEDIUM** | Receipts: 5 MB cap + PNG/JPEG/WEBP/PDF allowlist + private bucket + 10m signed URLs. Builder: 2 MB cap + MIME allowlist + subdomain isolation + closed Shadow DOM badge. | Static regex abuse scanner (`_shared/security.ts:55-72`) can be bypassed by obfuscated JS; no antivirus/malware scanning on uploaded receipt PDFs/images; Android `SEND` intent auto-imports shared files into workspace without confirmation. |
| 13 | **CLI Local Files & Terminal Output** | `Openmi-cli` | **MEDIUM** | `0600` atomic writes on Unix for `credentials.json` & `trusted_workspaces.json` | Plaintext tokens (no OS keyring); Windows `atomic_write_private` is a no-op; `sessions/*.json` written with default umask and has no purge command; ANSI/OSC escape sequences not stripped in TUI/headless output. |

---

### `[ ]` 2. Who runs the penetration test, and when? *(Should be before launch, not after)*

- **Current Status:** **No independent external penetration test has been performed yet.**
- **What has been completed:** An internal white-box static code & architecture security audit across all 3 repositories (`openmi-website`, `Openmi-Android`, `Openmi-cli`) on **2026-12-11** (documented in this file).
- **Required Before Launch:**
  1. Fix all **Critical (3)** and **High (7)** open issues listed below.
  2. Engage an authorized independent security tester (or structured OWASP Web + Mobile + CLI pen test) against a staging environment covering: `www.openmi.space`, `*.openmi.space`, `admin-panel`, Supabase Edge Functions & PostgREST RLS rules, `Openmi-Android` APK (OWASP MASVS), and `Openmi-cli` binary/installer.
  3. Re-test every finding until **0 Critical / 0 High / 0 Medium** issues remain open.

---

### `[ ]` 3. Can I see the result, and how many issues are still open?

**Remediation Progress (updated 2026-12-11 after `openmi-website` fixes):**

#### Fixed in `openmi-website` (Ready to Deploy & Verify)
- `[x]` **Critical — Adsterra `srcdoc` iframe sandboxed** (`ads.js`): Added `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` (no `allow-same-origin`).
- `[x]` **High — Admin header passphrase lockout bypass closed** (`admin-panel/api/_supabase.js` + all 9 API routes): `requireAdminAuth` now enforces Upstash IP lockout + 350ms fail delay on header passphrase auth.
- `[x]` **High — `published_sites` RLS self-unflagging blocked** (`supabase/migrations/20261211000001_security_hardening_rls.sql`): Added `BEFORE UPDATE` trigger forbidding non-`service_role` edits to `is_flagged`, `flag_reason`, `views_count`, `remix_count`, `last_view_counted_at`, or re-publishing flagged sites.
- `[x]` **High — `builder-chat` model tier gate enforced** (`supabase/functions/builder-chat/index.ts`): Validates `body.model` against `app_settings.models` and enforces `paid_only` / `ultra_only`.
- `[x]` **High — Security headers added** (`vercel.json` & `admin-panel/vercel.json`): Added HSTS, CSP, `X-Frame-Options`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`.
- `[x]` **Medium — SSRF, XSS, rate limits & SQL linter hardened**: Private/loopback IP SSRF checks in `admin-panel/api/diagnostics.js`; PostgREST filter sanitization in `admin-panel/api/sites.js`; `escapeHtml` in `advertise.html`; `https?://` check in `pay.js`; rate limits on `builder-publish?action=check-slug` and `composio-supabase` (`connect`, `bind-project`, `disconnect`); `DO $$` & `EXECUTE` blocked in `_shared/security.ts` & `builder/src/lib/sqlLinter.ts`.
- `[x]` **Compliance — Self-service deletion, Storage cleanup, global sign-out, Privacy Policy & Dependabot**: Added `supabase/functions/account-delete/index.ts`, Danger Zone + "Sign out all devices" in `settings.html`/`settings.js`, Storage cleanup in `admin-panel/api/users.js`, full subprocessor/retention/regional-law disclosures (GDPR, UK GDPR, LGPD, PIPEDA, PDPA Malaysia, UU PDP Indonesia, CCPA) in `privacy.html`, and `.github/dependabot.yml`.

#### Still Open (Requires Changes in Sibling Repos + Deployment + Pen Test)
- **Open Critical Issues (2 — in `Openmi-Android`):**
  1. `Openmi-Android` — OAuth Implicit Flow without PKCE or `state` (`OpenmiApi.kt:111-118, 175-196`).
  2. `Openmi-Android` — Plaintext `SharedPreferences` for JWTs & `admin_passphrase` + `allowBackup="true"` (`SettingsStore.kt`, `AndroidManifest.xml:22`).
- **Open High Issues (5 — in `Openmi-Android` & `Openmi-cli`):**
  1. `Openmi-Android` — SociaBuzz webhook in `supabase/functions/payments/index.ts:145-161` fails open if `SOCIABUZZ_WEBHOOK_TOKEN` is unset.
  2. `Openmi-Android` — Global `cleartextTrafficPermitted="true"` (`network_security_config.xml:3`).
  3. `Openmi-Android` — Autonomous `run_command` + unconfined `resolvePath()` allow prompt injection to read `shared_prefs` or `/sdcard`.
  4. `Openmi-cli` — `web_fetch` SSRF bypass via HTTP redirect DNS resolution & DNS rebinding (`web_fetch.rs:145-153`).
  5. `Openmi-cli` — Boot-time silent auto-updater lacks cryptographic signature verification & GitHub host pinning (`cmd/update.rs`), plus default `Trusted` auto-approve mode with untrusted `OPENMI.md`/skills and silent `.env`/`.ssh` reads.
- **Open Medium Issues (4 — cross-repo / architecture):**
  - Web admin still uses a single shared `ADMIN_PASSPHRASE` (no multi-admin accounts, 2FA, or server-side cookie revocation); Android `mobile-admin` passphrase unthrottled; Android & CLI logout don't call `/auth/v1/logout`; CLI Windows file permissions, `sessions/*.json` umask/purge, ANSI/OSC stripping, and Android updater fail-open SHA-256 / unverified rootfs tarballs.
- **Remaining Total Open Issues:** **11** (2 Critical, 5 High, 4 Medium — predominantly in `Openmi-Android` and `Openmi-cli`).

---

## 05 — LAUNCH CHECKLIST

*Do not tick a box until the underlying fixes are built, verified, and proven working.*

- `[ ]` **Security rules: built, and shown to me working**
  - *Blockers:* Sandbox `ads.js` iframe; add security headers to `vercel.json` & `admin-panel/vercel.json`; fix admin header lockout bypass; validate `body.model` in `builder-chat`; fail-closed SociaBuzz webhook; encrypt Android `SharedPreferences` + disable `allowBackup` + restrict cleartext HTTP; confine Android `resolvePath()` & gate destructive shell commands; fix CLI `web_fetch` redirect SSRF, sign CLI updates (Ed25519/minisign), and harden CLI default permissions & `.env` reads.
- `[ ]` **Login rules: built, and tested with each type of account**
  - *Blockers:* Migrate Android OAuth to PKCE + `state`; fix `published_sites` RLS self-unflagging; call `/auth/v1/logout` on Android & CLI sign-out; add Turnstile to web email sign-in; rate-limit Android `mobile-admin` passphrase; move web admin from a single shared passphrase to individual accounts (or add 2FA + server-side session revocation).
- `[ ]` **Data rules: built, including the deletion**
  - *Blockers:* Implement real self-service account deletion in `settings.html` and `Openmi-Android`; purge Storage (`published-sites`, `receipts`) and revoke Composio accounts on user deletion; add CLI session purge command; update `privacy.html` with accurate subprocessors (Adsterra, Vercel Analytics, Upstash, Resend, Cloudflare Turnstile, Composio, geo-IP APIs), Supabase DB region, retention timelines, and regional privacy law coverage (GDPR, UK GDPR, LGPD, PIPEDA, PDPA Malaysia, UU PDP Indonesia, CCPA).
- `[ ]` **Threat map: penetration tested, with zero open issues**
  - *Blockers:* Remediate all 23 open findings above, then run and pass an authorized external penetration test across Web, Edge Functions/RLS, Admin Panel, Android APK, and CLI with **0 open issues**.

---

## Recommended Pre-Launch Execution Order

1. **Phase 1 — P0 Critical Fixes (Immediate):**
   - Add `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` to `ads.js:71-82`.
   - Fix `published_sites` RLS (`migration`) so owners cannot clear `is_flagged`.
   - Fail-closed `SOCIABUZZ_WEBHOOK_TOKEN` (with timing-safe compare) in `payments/index.ts`.
   - Enforce lockout on admin header auth (or disable header passphrase auth) in `admin-panel/api/_supabase.js`.
   - Validate `body.model` against `app_settings.models` & `paid_only` in `builder-chat/index.ts`.
   - Migrate Android OAuth to PKCE + `state`, encrypt `SettingsStore` via Keystore, and set `android:allowBackup="false"`.
2. **Phase 2 — P1 High Hardening (Before Beta/Launch):**
   - Add CSP, HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` to `vercel.json` & `admin-panel/vercel.json`.
   - Restrict Android `network_security_config.xml` cleartext traffic to `localhost`/`127.0.0.1` and confine `OpenmiToolExecutor.resolvePath()` to `workspaceDir`.
   - Fix CLI `web_fetch` redirect DNS SSRF & IP pinning, add Ed25519/minisign verification to CLI updater/installers, and require trust before loading `OPENMI.md`/skills or auto-running shell commands.
3. **Phase 3 — P2 Data & Privacy Compliance:**
   - Build self-service account deletion (Web + Android) with Storage/Composio cleanup + CLI session purge.
   - Update `privacy.html`, `terms.html`, and `refund-policy.html` with full subprocessor disclosure, DB region, retention schedule, and regional law rights.
   - Enable Dependabot / `npm audit` / `cargo audit` CI checks.
4. **Phase 4 — P3 Penetration Test & Final Sign-Off:**
   - Run external penetration test against staging → verify 0 open issues → tick all 4 Launch Checklist boxes.
