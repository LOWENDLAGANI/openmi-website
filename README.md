# openmi-website

> **Openmi — Making for everyone**

Public website, live browser sandbox (`/try`), device-login approval (`/verify`), user console (`/dashboard`), pricing & checkout (`/pay`, `/receipt`), status page (`/status`), changelog (`/changelog`), and admin panel for **Openmi — your AI coding agent across Android, terminal, desktop, and web.**

## Open Source & Licensing Policy

- **The client apps are open source (MIT License):** [`Openmi-Android`](https://github.com/LOWENDLAGANI/Openmi-Android), [`Openmi-Desktop`](https://github.com/LOWENDLAGANI/Openmi-Desktop), and [`Openmi-cli`](https://github.com/LOWENDLAGANI/Openmi-cli).
- **The hosted Openmi Cloud backend is not open source.** Managed cloud endpoints, billing, and hosted model routing are operated by Openmi.

## Related Repositories

| Repository | Platform / Environment | License | Description |
| --- | --- | --- | --- |
| [`LOWENDLAGANI/Openmi-Android`](https://github.com/LOWENDLAGANI/Openmi-Android) | Android (Mobile) | MIT | Native Kotlin Android coding agent (`com.minetallest.openmi`) with embedded Linux shell. |
| [`LOWENDLAGANI/Openmi-Desktop`](https://github.com/LOWENDLAGANI/Openmi-Desktop) | Windows Desktop | MIT | Native Tauri v2 coding studio with multi-tab terminal, CodeMirror editor, and checkpoint undo. |
| [`LOWENDLAGANI/Openmi-cli`](https://github.com/LOWENDLAGANI/Openmi-cli) | Terminal CLI (macOS, Linux, Windows, Termux) | MIT | Fast Rust (`ratatui`) TUI and headless JSONL CI agent. |
| [`LOWENDLAGANI/openmi-website`](https://github.com/LOWENDLAGANI/openmi-website) *(this repo)* | Web | GPL-3.0 | Public website, `/try`, `/download`, `/pay`, `/dashboard`, `/changelog`, `/status`. |

## Release Cadence

We ship **one release per week** with a short changelog published on [`openmi.space/changelog`](https://www.openmi.space/changelog). Release versions in `dist/version.json` are resolved automatically from GitHub Releases during `node scripts/assemble-dist.mjs` — never hand-edit `dist/version.json`.

## Layout

- `/` — static website deployed via `vercel.json` (`node scripts/assemble-dist.mjs` → `dist/`).
- `docs/screenshots/` — product screenshots used on the homepage and docs.
- `admin-panel/` — admin dashboard UI and Vercel serverless API.
- `supabase/` — website-specific Supabase Edge Functions (e.g., `track`, `quick-login`, `account-delete`).

> For AI coding agents working in this repository, see [`AGENTS.md`](./AGENTS.md).