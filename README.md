# openmi-website

Website, device-login approval, payment pages, and admin panel for **Openmi** — an open source coding agent for desktop, phone, and terminal.

## Related Repositories (Same Project, Different Platforms)

Openmi is a single project split across three repositories by platform and workspace environment, sharing the same Openmi Cloud / Supabase backend (auth, credits, token bundles, payments, and device login):

| Repository | Platform / Environment | Description |
| --- | --- | --- |
| [`LOWENDLAGANI/openmi-website`](https://github.com/LOWENDLAGANI/openmi-website) *(this repo)* | Web / Cloud | Public website, device-login (`/verify`), dashboard (`/dashboard`), payment pages (`/pay`, `/receipt`), web builder, Supabase Edge Functions, and admin panel (`admin-panel/`). |
| [`LOWENDLAGANI/Openmi-Android`](https://github.com/LOWENDLAGANI/Openmi-Android) | Android (Mobile) | Native Android app (`com.minetallest.openmi`) with Material 3 Expressive UI, embedded Termux Linux terminal, and live Supabase integration. |
| [`LOWENDLAGANI/Openmi-cli`](https://github.com/LOWENDLAGANI/Openmi-cli) | Desktop & Terminal (Windows, Linux, macOS, Termux) | Interactive Rust (`ratatui`) TUI and headless coding agent connected to the managed Supabase backend. |

> For AI coding agents working in this repository, see [`AGENTS.md`](./AGENTS.md).

## Layout

- `/` — public website, device-login (`/verify`), dashboard (`/dashboard`), and payment pages (`/pay`, `/receipt`) deployed via `vercel.json`.
- `admin-panel/` — admin dashboard UI and Vercel serverless API (`admin-panel/vercel.json`).
- `supabase/` — shared Supabase Edge Functions and backend helpers.