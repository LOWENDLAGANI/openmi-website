# Openmi Platforms & Installation Guide

Canonical URL: https://www.openmi.space/docs/platforms
Downloads: https://www.openmi.space/download

Openmi runs across four platforms sharing a single Openmi Cloud account, synced BYOK providers, and consistent safety controls.

## Platform Comparison

| Platform | Package / Format | Local File Edits & Shell | Embedded Linux | Offline / Local BYOK |
| :--- | :--- | :--- | :--- | :--- |
| Windows Desktop | `.exe` installer (`x64`) | Yes (PathGuard sandboxed) | Uses Windows shell | Yes |
| Android | Native Kotlin `.apk` | Yes (inside embedded Linux) | Built-in Alpine or Ubuntu | Yes |
| Terminal CLI | Native Rust binary / npm (`@minetallestmc/openmi`) | Yes (PathGuard sandboxed) | Native OS + Termux `aarch64` | Yes |
| Web Repo Chat | Browser (`/try`) | Read-only GitHub repo chat | N/A | Cloud free/starter |

## 1. Windows Desktop (`Openmi-Desktop`)
- **Repository:** https://github.com/LOWENDLAGANI/Openmi-Desktop
- **Download:** https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/latest
- **Highlights:** Local-first coding agent, PathGuard sandboxing, live reviewable diffs, exact-byte `/undo`, MCP servers, optional "Open with Openmi" folder context menu, local BYOK, and Openmi Cloud.

## 2. Android (`Openmi-Android`)
- **Repository:** https://github.com/LOWENDLAGANI/Openmi-Android
- **Direct APK:** https://www.openmi.space/apk
- **Checksums:** https://github.com/LOWENDLAGANI/Openmi-Android/releases/latest/download/SHA256SUMS.txt
- **Highlights:** Native Kotlin Material 3 UI, built-in Alpine or Ubuntu Linux shell, `/` command box, Skills screen, `OPENMI.md`/`CLAUDE.md`/`AGENTS.md` project rules, hooks, MCP screen, custom agents, undo checkpoints, `/compact`, and chat export.

## 3. Terminal CLI (`Openmi-cli`)
- **Repository:** https://github.com/LOWENDLAGANI/Openmi-cli
- **Install:** `npm install -g @minetallestmc/openmi && openmi login && openmi`
- **Highlights:** Fast native Rust `ratatui` TUI, headless CI/CD (`openmi run --json`), SSH/tmux friendly, Android Termux (`aarch64`) support without OpenSSL issues, exact-byte `/undo`, `/rewind`, MCP, and Claude Code import. Check https://www.openmi.space/download for live CLI release availability.

## 4. Web Repo Chat (`/try`)
- **URL:** https://www.openmi.space/try
- **Highlights:** Zero-install, no-signup read-only chat over any public GitHub repository directly in your browser.
