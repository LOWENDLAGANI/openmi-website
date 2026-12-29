# Openmi Documentation

Canonical URL: https://www.openmi.space/docs
Full AI reference: https://www.openmi.space/llms-full.txt

Sub-guides:
- Platforms & Installation: https://www.openmi.space/docs/platforms ([Markdown](https://www.openmi.space/docs/platforms.md))
- OpenAI-Compatible API: https://www.openmi.space/docs/api ([Markdown](https://www.openmi.space/docs/api.md))
- Frequently Asked Questions: https://www.openmi.space/docs/faq ([Markdown](https://www.openmi.space/docs/faq.md))
- Features Directory: https://www.openmi.space/features

## 1. Quickstart

### CLI
```bash
npm install -g @minetallestmc/openmi
openmi login
openmi
```

### Windows Desktop
Download `Openmi-Desktop-Setup-*-x64.exe` from https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/latest, run the installer, open a project folder, and sign in to Openmi Cloud or configure local BYOK.

### Android
Download `openmi-android.apk` from https://www.openmi.space/apk (checksums at https://github.com/LOWENDLAGANI/Openmi-Android/releases/latest/download/SHA256SUMS.txt), install, and pick Alpine or Ubuntu for the built-in Linux shell.

### Coming from Claude Code
Openmi reads `CLAUDE.md`, `.claude/skills`, `.claude/commands`, `.claude/agents`, and `.mcp.json` automatically in trusted folders. Run `openmi import-claude --dry-run` to preview copying them into `.openmi/`.

## 2. Commands

### Slash commands (CLI)
- `/plan` — Plan changes before editing.
- `/diff` — View session diffs.
- `/undo [file|run_id]` — Exact-byte rollback.
- `/model [name]` — Switch model or provider.
- `/skills` — List, install, remove, and reload skills.
- `/agents` — List and inspect helper agents.
- `/rewind` — Go back to an earlier turn (chat only, files only, or both).
- `/context` — Show what is using the context window.
- `/status` — Show session, model, mode, and folder trust status.
- `/doctor` — Check your setup for problems.
- `/export [md|json]` — Save the conversation as Markdown or JSON.
- `/add-dir <path>` — Allow the agent to work in an extra folder.
- `/permissions` — Show and change the permission mode and allow/ask/block rules.
- `/mcp` / `/mcp add` — MCP server status, restart, and adding stdio or remote HTTP servers.
- `/<name> [args]` — Run a skill or command named `<name>`.

### Terminal commands
- `openmi run "..." --json` — Headless JSONL run for CI.
- `openmi skills list` — List installed skills and sources.
- `openmi skills install <file-or-url> [--project] [--force]` — Install a skill from a local `.md` file or HTTPS URL.
- `openmi skills remove <name> [--project]` — Remove an installed skill.
- `openmi import-claude [--dry-run] [--force]` — Copy Claude Code project files into `.openmi/`.
- `openmi mcp add` — Add an MCP server from the command line.

## 3. Project Rules
Add `OPENMI.md`, `CLAUDE.md`, or `AGENTS.md` at your repo root. Loaded automatically once the folder is trusted (priority: `OPENMI.md` → `CLAUDE.md` → `AGENTS.md`). Subfolder rule files load when tools access that subfolder. Include other files with `@path/to/file.md` (up to 5 levels deep).

## 4. Permissions & Folder Trust
- `PathGuard` locks file access to your workspace.
- Modes: `read-only`, `ask` (default), `trusted` (`--yes`), and `full access` (Android, requires typed confirmation).
- Allow/ask/block rules live in `.openmi/settings.json`.
- Untrusted folders load no project rules, skills, agents, hooks, or MCP servers; global config in `~/.config/openmi/` still loads.

## 5. Skills, Custom Agents, Hooks & MCP
- **Skills:** Markdown files with YAML frontmatter in `~/.config/openmi/skills/`, `.openmi/skills/`, `.claude/skills/`, or `.claude/commands/`.
- **Custom Agents:** Built-in `explore`, `researcher`, `worker`, plus custom `.md` agents in `.openmi/agents/`, `~/.config/openmi/agents/`, or `.claude/agents/`.
- **Hooks:** Shell commands in `.openmi/settings.json` or `~/.config/openmi/settings.json` (`PreToolUse`, `PostToolUse`, `Stop`, `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PermissionRequest`, `PreCompact`, `Notification`, `SubagentStop`).
- **MCP Servers:** Configured in `~/.config/openmi/mcp.json`, `.openmi/mcp.json`, or `.mcp.json` (local stdio or remote HTTP).

## 6. Cloud-Synced BYOK
Add OpenAI-compatible API keys at https://www.openmi.space/provider. AES-256-GCM encrypted, synced across all devices, 0x Openmi token cost.

## 7. Web Search & Researcher Sub-agent
Built-in read-only `web_search`, `web_fetch`, and `spawn_agent` (`subagent_type: "researcher"`) tools backed by the Openmi Cloud search proxy.
