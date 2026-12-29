# Openmi Frequently Asked Questions (FAQ)

Canonical URL: https://www.openmi.space/docs/faq

## General

### What is Openmi?
Openmi is an MIT open-source AI coding agent and OpenAI-compatible AI cloud platform available on Windows Desktop, Android (with a built-in Alpine/Ubuntu Linux shell), Terminal CLI (Rust TUI & headless CI), and read-only Web Repo Chat.

### Is Openmi free to try?
Yes. Every new account starts with 2,000,000 (2M) free starter tokens with no credit card required and no daily reset. You can also try read-only Web Repo Chat at https://www.openmi.space/try without signing up, or use your own API keys (BYOK) at 0x Openmi token cost.

### Which platforms does Openmi support?
- Windows Desktop (`.exe` installer, `Openmi-Desktop`)
- Android (native Kotlin APK with embedded Alpine/Ubuntu Linux shell, `Openmi-Android`)
- Terminal CLI (macOS, Linux, Windows, and Android Termux `aarch64`, `Openmi-cli`)
- Web Repo Chat (any modern browser at https://www.openmi.space/try)

## Pricing & Billing

### Do Openmi passes auto-renew?
No. Every pass (15-Day Pass at RM 14.99, 30-Day Pro Pass at RM 29, 30-Day Ultra Pass at RM 89) is a one-time payment with no recurring subscription or automatic renewal.

### Do Quota top-up tokens expire?
No. Quota top-up tokens (RM 1 = 1,000,000 tokens) never expire.

### Does BYOK (Bring Your Own Key) cost Openmi tokens?
No. Using your own API keys via https://www.openmi.space/provider costs 0x Openmi tokens.

### What is Openmi's refund policy?
Paid passes and Quota wallet purchases are non-refundable once provisioned. Test Openmi with the 2M free starter tokens first. Full details: https://www.openmi.space/refund-policy.

## Security & Privacy

### How does Openmi protect my workspace files?
Openmi uses PathGuard sandboxing to confine file access to your workspace, folder trust gates so untrusted repositories never execute project rules/hooks/MCP servers automatically, and exact-byte pre-write checkpoints (`/undo`, `/rewind`) that preserve UTF-8 BOM and CRLF endings.

### How are BYOK API keys stored?
Cloud-synced BYOK keys on https://www.openmi.space/provider are encrypted with AES-256-GCM.

## Compatibility & Extensibility

### Can I migrate from Claude Code to Openmi?
Yes. Openmi reads `CLAUDE.md`, `.claude/skills`, `.claude/commands`, `.claude/agents`, and `.mcp.json` natively in trusted folders. Run `openmi import-claude --dry-run` to preview copying them into `.openmi/`.

### Does Openmi support MCP (Model Context Protocol) servers?
Yes. Configure local stdio or remote HTTP MCP servers in `~/.config/openmi/mcp.json`, `.openmi/mcp.json`, or `.mcp.json`, or add them via `openmi mcp add` / `/mcp add`.

### Can I use Openmi's API from other tools?
Yes. Use `https://www.openmi.space/api/v1` with an `opm_live_...` API key from `/dashboard` in any OpenAI-compatible SDK or client. See https://www.openmi.space/docs/api.

## Support
Contact `support@openmi.space` or visit https://www.openmi.space/support.
