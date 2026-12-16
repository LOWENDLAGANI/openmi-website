# AGENTS.md

Instructions and project context for AI coding agents and contributors working in `LOWENDLAGANI/openmi-website`.

## Openmi Multi-Repo Ecosystem

This repository is **one part of the Openmi project**. The project is split across multiple repositories for different platforms and working environments, but they belong to the **same project** and share the same **Openmi Cloud / Supabase** backend:

- **Web & Admin (this repo):** https://github.com/LOWENDLAGANI/openmi-website
  - Public website, download/install pages, device-login approval (`/verify`), user dashboard (`/dashboard`), payments & receipts (`/pay`, `/receipt`), Supabase Edge Functions (`supabase/`), and admin panel (`admin-panel/`).
- **Android App:** https://github.com/LOWENDLAGANI/Openmi-Android
  - Native Android coding assistant (`com.minetallest.openmi`) with Material 3 Expressive UI and embedded Termux Linux, connected directly to the same Openmi Cloud / Supabase backend.
- **Desktop App:** https://github.com/LOWENDLAGANI/Openmi-Desktop
  - Native Windows Desktop coding assistant, connected to the same Openmi Cloud / Supabase backend.
- **Terminal CLI:** https://github.com/LOWENDLAGANI/Openmi-cli
  - Interactive Rust (`ratatui`) TUI and headless coding agent for Windows, Linux, macOS, and Termux (`aarch64`), connected to the same managed Supabase backend for auth and credits.

## Cross-Repo Coordination Guidelines

When making changes in this repository, keep in mind that `Openmi-Android`, `Openmi-Desktop`, and `Openmi-cli` are sibling clients of the same product:

1. **Shared backend & contracts:** Changes to Supabase Edge Functions (`supabase/`), auth/device-login (`/verify`), credit/token bundle logic, SociaBuzz payments (`/pay`), or admin panel endpoints (`admin-panel/`) may affect `Openmi-Android`, `Openmi-Desktop`, and `Openmi-cli`. Preserve backwards compatibility or coordinate updates across repos.
2. **Branding & copy:** Openmi spans desktop, Android, and terminal — avoid treating it as CLI-only or Android-only unless a section is explicitly platform-specific.
3. **Links & downloads:** Keep links to `LOWENDLAGANI/Openmi-Android`, `LOWENDLAGANI/Openmi-Desktop`, and `LOWENDLAGANI/Openmi-cli` accurate when updating download, documentation, or feature pages.
4. **Cross-repo context:** If a task involves mobile app, desktop app, or CLI/TUI behavior, note that those codebases live in `LOWENDLAGANI/Openmi-Android`, `LOWENDLAGANI/Openmi-Desktop`, and `LOWENDLAGANI/Openmi-cli` respectively, not in this repo.
