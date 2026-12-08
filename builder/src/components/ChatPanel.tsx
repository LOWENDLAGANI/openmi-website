import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  Database,
  FileCode2,
  History,
  Loader2,
  MessageSquare,
  Play,
  RotateCcw,
  Square,
  Wrench,
  X,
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
  showCheckpoints: boolean;
  onCloseCheckpoints: () => void;
  onOpenFileInCode: (path: string) => void;
  onSendPrompt: (prompt: string) => void;
  onStopGeneration: () => void;
  onRestoreVersion: (version: BuilderVersion) => void;
  onApplySql: (messageId: string, proposal: SqlProposal) => void;
  onAutoFixSqlError: (sql: string, errorMessage: string) => void;
  widthPx: number;
  className?: string;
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
  showCheckpoints,
  onCloseCheckpoints,
  onOpenFileInCode,
  onSendPrompt,
  onStopGeneration,
  onRestoreVersion,
  onApplySql,
  onAutoFixSqlError,
  widthPx,
  className = "",
}: ChatPanelProps) {
  const [prompt, setPrompt] = useState("");
  const [copiedProposalId, setCopiedProposalId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current && !showCheckpoints) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, statusText, showCheckpoints]);

  function handleSubmit() {
    const trimmed = prompt.trim();
    if (!trimmed || isGenerating) return;
    setPrompt("");
    onSendPrompt(trimmed);
  }

  async function handleCopySql(proposal: SqlProposal) {
    try {
      await navigator.clipboard.writeText(proposal.sql);
      setCopiedProposalId(proposal.id);
      window.setTimeout(() => {
        setCopiedProposalId((cur) => (cur === proposal.id ? null : cur));
      }, 1800);
    } catch {
      // ignore clipboard errors in restricted browsers
    }
  }

  return (
    <aside className={`chat-rail ${className}`} style={{ width: widthPx }}>
      {remixedFromSlug && (
        <div className="remix-banner">
          Remixed from {remixedFromSlug}.openmi.space
        </div>
      )}

      {showCheckpoints ? (
        <>
          <div className="chat-subbar">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <History size={14} style={{ color: "var(--pink)" }} />
              Checkpoints ({versions.length})
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={onCloseCheckpoints}
              aria-label="Back to chat"
            >
              <X size={14} />
            </button>
          </div>

          <div className="chat-scroll">
            {versions.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-icon">
                  <History size={18} />
                </div>
                <h3>No checkpoints yet</h3>
                <p>Checkpoints are empty. A snapshot is saved automatically after each generation.</p>
              </div>
            ) : (
              versions.map((v) => (
                <div
                  key={v.id}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    border: `1px solid ${v.version_number === activeVersionNumber ? "var(--pink)" : "var(--border)"}`,
                    background: v.version_number === activeVersionNumber ? "var(--pink-soft)" : "var(--surface)",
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
        </>
      ) : (
        <>
          <div className="chat-scroll" ref={scrollRef}>
            {messages.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-icon accent">
                  <MessageSquare size={18} />
                </div>
                <h3>Chat is empty</h3>
                <p>
                  Describe what you want to build or change below. Generated files will appear live in the preview on the right.
                </p>
              </div>
            ) : (
              messages.map((m) => (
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
                        <button
                          key={f}
                          type="button"
                          className="file-chip"
                          onClick={() => onOpenFileInCode(f)}
                          title={`Open ${f} in Code`}
                        >
                          <FileCode2 size={11} />
                          {f}
                        </button>
                      ))}
                    </div>
                  )}

                  {m.sqlProposals &&
                    m.sqlProposals.map((proposal) => {
                      const lint = lintSqlMigration(proposal.sql);
                      const isManualBackend = Boolean(backend && backend.connection_id === null);
                      const isCopied = copiedProposalId === proposal.id;
                      return (
                        <div key={proposal.id} className="sql-card">
                          <div className="sql-card-head">
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                              <Database size={13} />
                              {proposal.title}
                            </span>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => handleCopySql(proposal)}
                                title="Copy SQL to clipboard"
                              >
                                {isCopied ? <Check size={11} /> : <Copy size={11} />}
                                {isCopied ? "Copied" : "Copy SQL"}
                              </button>
                              {proposal.status === "applied" ? (
                                <span className="pill-badge live">
                                  <CheckCircle2 size={11} />
                                  Applied
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-lime"
                                  disabled={!lint.ok || proposal.status === "applying" || !backend || isManualBackend}
                                  onClick={() => onApplySql(m.id, proposal)}
                                >
                                  <Play size={11} />
                                  {proposal.status === "applying" ? "Running…" : "Apply SQL"}
                                </button>
                              )}
                            </div>
                          </div>
                          <pre>{proposal.sql}</pre>
                          <div className="sql-card-foot">
                            {!backend && (
                              <div className="sql-warn">
                                Connect a Supabase project in the Database tab to run this migration.
                              </div>
                            )}
                            {isManualBackend && proposal.status !== "applied" && (
                              <div className="sql-warn">
                                Manual connection active — copy this SQL into your Supabase SQL Editor, or connect Composio OAuth for 1-click apply.
                              </div>
                            )}
                            {lint.blockedReasons.map((r) => (
                              <div key={r} className="sql-err">
                                <AlertTriangle size={12} style={{ verticalAlign: "middle", marginRight: 4 }} />
                                {r}
                              </div>
                            ))}
                            {!lint.ok && backend && proposal.status !== "applied" && (
                              <div>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={isGenerating}
                                  onClick={() => onAutoFixSqlError(proposal.sql, lint.blockedReasons.join(" "))}
                                >
                                  <Wrench size={11} />
                                  Auto-Fix SQL
                                </button>
                              </div>
                            )}
                            {lint.warnings.map((w) => (
                              <div key={w} className="sql-warn">
                                <AlertTriangle size={12} style={{ verticalAlign: "middle", marginRight: 4 }} />
                                {w}
                              </div>
                            ))}
                            {proposal.status === "failed" && proposal.errorMessage && (
                              <div
                                className="sql-err"
                                style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}
                              >
                                <span>{proposal.errorMessage}</span>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={isGenerating}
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
              ))
            )}

            {isGenerating && (
              <div className="generating-pill">
                <Loader2 size={13} className="spin" />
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
                    ? `How can Openmi help with ${backend.supabase_project_name}?`
                    : "How can Openmi help you today?"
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
                  Auto-Heal
                </label>

                {isGenerating ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={onStopGeneration}
                    title="Stop generation"
                  >
                    <Square size={11} />
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    className="send-circle"
                    onClick={handleSubmit}
                    disabled={!prompt.trim()}
                    title="Send prompt"
                    aria-label="Send prompt"
                  >
                    <ArrowUp size={16} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
