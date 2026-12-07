import { useEffect, useState } from "react";
import { CheckCircle2, Database, ExternalLink, Lock, RefreshCw, ShieldCheck, Unlink, X } from "lucide-react";
import {
  bindSupabaseProject,
  disconnectComposioSupabase,
  fetchComposioStatus,
  fetchUserSupabaseProjects,
  initiateComposioConnect,
} from "../lib/builderApi";
import type {
  ComposioStatusResponse,
  ProjectBackendBinding,
  ProjectFiles,
  SupabaseProjectOption,
} from "../lib/types";

interface DatabaseDrawerProps {
  open: boolean;
  onClose?: () => void;
  accessToken: string;
  projectId: string;
  projectTitle?: string;
  projectDescription?: string;
  projectFiles?: ProjectFiles;
  onBackendChanged: (backend: ProjectBackendBinding | null) => void;
  inline?: boolean;
}

export function DatabaseDrawer({
  open,
  onClose,
  accessToken,
  projectId,
  projectTitle,
  projectDescription,
  projectFiles,
  onBackendChanged,
  inline = false,
}: DatabaseDrawerProps) {
  const [status, setStatus] = useState<ComposioStatusResponse | null>(null);
  const [projects, setProjects] = useState<SupabaseProjectOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function loadStatus() {
    setLoading(true);
    setError("");
    try {
      const s = await fetchComposioStatus(accessToken, projectId);
      setStatus(s);
      onBackendChanged(s.project_backend);
      if (s.is_paid && s.connection?.status === "connected") {
        const list = await fetchUserSupabaseProjects(accessToken);
        setProjects(list.projects);
      } else {
        setProjects([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load database status.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open || inline) {
      loadStatus();
    }
  }, [open, inline, projectId]);

  useEffect(() => {
    if (inline || !open || !onClose) return;
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === "Escape") onClose?.();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inline, open, onClose]);

  if (!open && !inline) return null;

  async function handleConnect() {
    setBusy(true);
    setError("");
    try {
      const res = await initiateComposioConnect(accessToken);
      if (res.redirect_url) {
        window.location.href = res.redirect_url;
        return;
      }
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "OAuth connection failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleBind(proj: SupabaseProjectOption) {
    setBusy(true);
    setError("");
    try {
      const res = await bindSupabaseProject(accessToken, {
        project_id: projectId,
        supabase_project_ref: proj.ref,
        supabase_project_name: proj.name,
        supabase_anon_key: proj.anon_key,
        project_title: projectTitle,
        project_description: projectDescription,
        project_files: projectFiles,
        sync_local_project: true,
      });
      onBackendChanged(res.backend);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not bind Supabase project.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    setBusy(true);
    setError("");
    try {
      await disconnectComposioSupabase(accessToken);
      setProjects([]);
      onBackendChanged(null);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Disconnect failed.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <>
      <div className="modal-head">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Database size={18} style={{ color: "var(--pink)" }} />
          <h2>Full-Stack Supabase (BYO DB)</h2>
        </div>
        {!inline && onClose && (
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        )}
      </div>

        {loading && <p style={{ fontSize: 13.5, color: "var(--muted)" }}>Loading connection status…</p>}

        {error && (
          <div className="sql-err" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}

        {!loading && status && !status.is_paid && (
          <div
            style={{
              padding: 20,
              borderRadius: 16,
              border: "1px solid var(--pink)",
              background: "var(--pink-soft)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 15, marginBottom: 8 }}>
              <Lock size={16} />
              Unlock Full-Stack Mode with a Paid Pass
            </div>
            <p style={{ margin: "0 0 14px", fontSize: 13.5, lineHeight: 1.55, color: "var(--ink-2)" }}>
              Connect your own Supabase account via Composio OAuth so Openmi can automatically provision Postgres tables, Row-Level Security (RLS) policies, and Auth SDK wiring directly into your database — at zero database hosting cost to you.
            </p>
            <ul style={{ margin: "0 0 16px", paddingLeft: 18, fontSize: 13, color: "var(--ink-2)", lineHeight: 1.7 }}>
              <li>15-day Paid Pass (RM14.99) · 30-day Paid Pass (RM29) · Ultra (RM89)</li>
              <li>Automatic Postgres DDL + RLS policy generation &amp; self-healing SQL</li>
              <li>Up to 25–100 live <code>*.openmi.space</code> deployments</li>
            </ul>
            <a href="/pay" className="btn btn-primary">
              Upgrade Pass
              <ExternalLink size={13} />
            </a>
          </div>
        )}

        {!loading && status && status.is_paid && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {status.mock_mode && (
              <div className="sql-warn" style={{ fontSize: 12.5 }}>
                <strong>Sandbox Mode:</strong> Live Composio OAuth secrets are not configured on the server yet. You can test the full OAuth, project binding, and SQL/RLS migration flow in sandbox mode right now.
              </div>
            )}

            <div
              style={{
                padding: 14,
                borderRadius: 14,
                border: "1px solid var(--border)",
                background: "var(--bg)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
              }}
            >
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>Composio Supabase Account</div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>
                  {status.connection?.status === "connected"
                    ? `Connected${status.connection.is_mock ? " (Sandbox)" : ""}`
                    : "Not connected yet"}
                </div>
              </div>
              {status.connection?.status === "connected" ? (
                <div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="btn btn-sm" onClick={loadStatus} disabled={busy}>
                    <RefreshCw size={13} />
                  </button>
                  <button type="button" className="btn btn-sm" onClick={handleDisconnect} disabled={busy}>
                    <Unlink size={13} />
                    Disconnect
                  </button>
                </div>
              ) : (
                <button type="button" className="btn btn-lime" onClick={handleConnect} disabled={busy}>
                  <Database size={14} />
                  {busy ? "Connecting…" : "Connect Supabase via Composio"}
                </button>
              )}
            </div>

            {status.connection?.status === "connected" && (
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                  Bind a Supabase Project to this App
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {projects.map((p) => {
                    const isBound = status.project_backend?.supabase_project_ref === p.ref;
                    return (
                      <div
                        key={p.ref}
                        style={{
                          padding: 12,
                          borderRadius: 12,
                          border: `1px solid ${isBound ? "var(--ok)" : "var(--border)"}`,
                          background: isBound ? "var(--ok-soft)" : "var(--bg)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{p.name}</div>
                          <div style={{ fontSize: 11.5, color: "var(--muted)", fontFamily: "JetBrains Mono, monospace" }}>
                            {p.supabase_url} {p.region ? `· ${p.region}` : ""}
                          </div>
                        </div>
                        {isBound ? (
                          <span className="pill-badge live">
                            <CheckCircle2 size={12} />
                            Active
                          </span>
                        ) : (
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => handleBind(p)} disabled={busy}>
                            Use Project
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {status.project_backend && (
              <div style={{ padding: 14, borderRadius: 14, border: "1px solid var(--border)", background: "var(--bg)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                  <ShieldCheck size={15} />
                  Provisioned Tables ({status.project_backend.schema_snapshot?.length ?? 0})
                </div>
                {status.project_backend.schema_snapshot?.length ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {status.project_backend.schema_snapshot.map((t, idx) => (
                      <span key={`${t.table}-${idx}`} className="file-chip">
                        {t.table} {t.rls_enabled !== false ? "· RLS ✓" : "· No RLS"}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p style={{ margin: 0, fontSize: 12.5, color: "var(--muted)" }}>
                    No tables provisioned yet. Ask Openmi to build a full-stack feature (e.g. "Add user login and a saved bookmarks table") to generate SQL + RLS migrations.
                  </p>
                )}
              </div>
            )}

            {status.migrations?.length > 0 && (
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Recent SQL Migrations</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {status.migrations.slice(0, 5).map((m) => (
                    <div
                      key={m.id}
                      style={{
                        padding: 8,
                        borderRadius: 10,
                        border: "1px solid var(--border)",
                        fontSize: 11.5,
                        fontFamily: "JetBrains Mono, monospace",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                        <strong>{m.status.toUpperCase()}</strong>
                        <span style={{ color: "var(--muted)" }}>
                          {new Date(m.executed_at).toLocaleTimeString()}
                        </span>
                      </div>
                      <div style={{ color: "var(--muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {m.sql_text}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
    </>
  );

  if (inline) {
    return (
      <div className="database-stage">
        <div className="database-stage-inner">{content}</div>
      </div>
    );
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 580 }} onClick={(e) => e.stopPropagation()}>
        {content}
      </div>
    </div>
  );
}
