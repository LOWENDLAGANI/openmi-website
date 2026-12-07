import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  Database,
  History,
  MessageSquare,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Wrench,
} from "lucide-react";
import { lintSqlMigration } from "../lib/sqlLinter";
import type { BuilderVersion, ChatMessage, ProjectBackendBinding, SqlProposal } from "../lib/types";

interface ChatPanelProps {
  messages: ChatMessage[];
  versions: BuilderVersion[];
  activeVersionNumber: number;
  remixedFromSlug?: string | null;
  isGenerating: boolean;
  statusText: string;
  autoHealEnabled: boolean;
  onToggleAutoHeal: (v: boolean) => void;
  backend: ProjectBackendBinding | null;
  onSendPrompt: (prompt: string) => void;
  onStopGeneration: () => void;
  onRestoreVersion: (version: BuilderVersion) => void;
  onApplySql: (messageId: string, proposal: SqlProposal) => void;
  onAutoFixSqlError: (sql: string, errorMessage: string) => void;
}

export function ChatPanel({
  messages,
  versions,
  activeVersionNumber,
  remixedFromSlug,
  isGenerating,
  statusText,
  autoHealEnabled,
  onToggleAutoHeal,
  backend,
  onSendPrompt,
  onStopGeneration,
  onRestoreVersion,
  onApplySql,
  onAutoFixSqlError,
}: ChatPanelProps) {
  const [tab, setTab] = useState<"chat" | "history">("chat");
  const [prompt, setPrompt] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, statusText]);

  function handleSubmit() {
    const trimmed = prompt.trim();
    if (!trimmed || isGenerating) return;
    setPrompt("");
    onSendPrompt(trimmed);
  }

  return (
    <aside className="chat-rail">
      <div className="rail-tabs">
        <button
          type="button"
          className={`rail-tab ${tab === "chat" ? "active" : ""}`}
          onClick={() => setTab("chat")}
        >
          <MessageSquare size={14} />
          Prompt
        </button>
        <button
          type="button"
          className={`rail-tab ${tab === "history" ? "active" : ""}`}
          onClick={() => setTab("history")}
        >
          <History size={14} />
          Checkpoints ({versions.length})
        </button>
      </div>

      {remixedFromSlug && (
        <div className="remix-banner">
          <span>Remixed from {remixedFromSlug}.openmi.space</span>
        </div>
      )}

      {tab === "chat" ? (
        <>
          <div className="chat-scroll" ref={scrollRef}>
            {messages.length === 0 && (
              <div style={{ padding: "18px 6px", textAlign: "center", color: "var(--muted)" }}>
                <Sparkles size={24} style={{ marginBottom: 8, color: "var(--pink-ink)" }} />
                <div style={{ fontWeight: 700, color: "var(--ink)", marginBottom: 6 }}>
                  What should we build today?
                </div>
                <p style={{ margin: "0 0 14px", fontSize: 12.5, lineHeight: 1.5 }}>
                  Describe any app, landing page, or interactive tool. Openmi edits your files live and auto-fixes runtime errors.
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {[
                    "Build a minimalist personal habit tracker with streak calendar",
                    "Turn this into a dark glassmorphism portfolio with project cards",
                    backend
                      ? "Add Supabase Auth login and a private notes table with RLS"
                      : "Create an interactive Malaysia travel budget planner in MYR",
                  ].map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="btn btn-sm"
                      style={{ justifyContent: "flex-start", textAlign: "left", whiteSpace: "normal" }}
                      onClick={() => onSendPrompt(suggestion)}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`msg ${m.isAutoFix ? "autofix" : m.role}`}
              >
                {m.isAutoFix && (
                  <div style={{ display: "flex", alignItems: "center", gap: 5, fontWeight: 700, marginBottom: 4 }}>
                    <Wrench size={13} />
                    Self-Healing Loop
                  </div>
                )}
                <div>{m.content}</div>

                {m.filesUpdated && m.filesUpdated.length > 0 && (
                  <div className="file-chips">
                    {m.filesUpdated.map((f) => (
                      <span key={f} className="file-chip">
                        ✓ {f}
                      </span>
                    ))}
                  </div>
                )}

                {m.sqlProposals &&
                  m.sqlProposals.map((proposal) => {
                    const lint = lintSqlMigration(proposal.sql);
                    return (
                      <div key={proposal.id} className="sql-card">
                        <div className="sql-card-head">
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                            <Database size={13} />
                            {proposal.title}
                          </span>
                          {proposal.status === "applied" ? (
                            <span className="pill-badge live">
                              <CheckCircle2 size={11} />
                              Applied
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm btn-lime"
                              disabled={!lint.ok || proposal.status === "applying" || !backend}
                              onClick={() => onApplySql(m.id, proposal)}
                            >
                              <Play size={11} />
                              {proposal.status === "applying" ? "Running…" : "Apply SQL"}
                            </button>
                          )}
                        </div>
                        <pre>{proposal.sql}</pre>
                        <div className="sql-card-foot">
                          {!backend && (
                            <div className="sql-warn">
                              Bind a Supabase project in the Database drawer to run this migration.
                            </div>
                          )}
                          {lint.blockedReasons.map((r) => (
                            <div key={r} className="sql-err">
                              <AlertTriangle size={12} style={{ verticalAlign: "middle", marginRight: 4 }} />
                              {r}
                            </div>
                          ))}
                          {lint.warnings.map((w) => (
                            <div key={w} className="sql-warn">
                              <AlertTriangle size={12} style={{ verticalAlign: "middle", marginRight: 4 }} />
                              {w}
                            </div>
                          ))}
                          {proposal.status === "failed" && proposal.errorMessage && (
                            <div className="sql-err" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                              <span>{proposal.errorMessage}</span>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => onAutoFixSqlError(proposal.sql, proposal.errorMessage!)}
                              >
                                <Wrench size={11} />
                                Auto-Fix SQL
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            ))}

            {isGenerating && (
              <div style={{ fontSize: 12, color: "var(--muted)", display: "flex", alignItems: "center", gap: 6 }}>
                <Sparkles size={13} />
                {statusText || "Thinking…"}
              </div>
            )}
          </div>

          <div className="composer-wrap">
            <div className="composer-box">
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                placeholder={
                  backend
                    ? `Prompt full-stack app (${backend.supabase_project_name})…`
                    : "Describe changes or a new app…"
                }
                disabled={isGenerating}
              />
              <div className="composer-foot">
                <label className="autofix-toggle" title="Automatically repair preview runtime errors">
                  <input
                    type="checkbox"
                    checked={autoHealEnabled}
                    onChange={(e) => onToggleAutoHeal(e.target.checked)}
                  />
                  Auto-Heal errors
                </label>

                {isGenerating ? (
                  <button type="button" className="btn btn-sm" onClick={onStopGeneration}>
                    <Square size={12} />
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={handleSubmit}
                    disabled={!prompt.trim()}
                  >
                    <ArrowUp size={14} />
                    Build
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="chat-scroll">
          {versions.length === 0 ? (
            <p style={{ fontSize: 13, color: "var(--muted)", textAlign: "center", marginTop: 24 }}>
              Checkpoints are saved automatically after every generation so you can undo anytime.
            </p>
          ) : (
            versions.map((v) => (
              <div
                key={v.id}
                style={{
                  padding: 12,
                  borderRadius: 12,
                  border: `1px solid ${v.version_number === activeVersionNumber ? "var(--pink)" : "var(--border)"}`,
                  background: v.version_number === activeVersionNumber ? "var(--pink-soft)" : "var(--bg)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <strong style={{ fontSize: 13 }}>Checkpoint v{v.version_number}</strong>
                  <span style={{ fontSize: 11, color: "var(--muted)" }}>
                    {new Date(v.created_at).toLocaleTimeString()}
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: "var(--ink-2)", marginBottom: 8 }}>
                  {v.summary || v.prompt || "Snapshot"}
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onRestoreVersion(v)}
                >
                  <RotateCcw size={12} />
                  Restore v{v.version_number}
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </aside>
  );
}
