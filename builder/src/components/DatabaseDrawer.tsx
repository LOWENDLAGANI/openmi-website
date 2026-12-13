import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Unlink,
  X,
} from "lucide-react";
import {
  bindSupabaseProject,
  disconnectComposioSupabase,
  fetchComposioStatus,
  fetchUserSupabaseProjects,
  initiateComposioConnect,
  unbindSupabaseProject,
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

const ALLOWED_OAUTH_REDIRECT_HOSTS = [
  "composio.dev",
  "supabase.com",
  "supabase.co",
  "github.com",
];

export function isSafeOAuthRedirectUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_OAUTH_REDIRECT_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`),
    );
  } catch {
    return false;
  }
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
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState("");
  const [projectsDiagnostic, setProjectsDiagnostic] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [manualOpen, setManualOpen] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualKey, setManualKey] = useState("");

  const loadProjects = useCallback(async () => {
    setProjectsLoading(true);
    setProjectsError("");
    setProjectsDiagnostic("");
    try {
      const list = await fetchUserSupabaseProjects(accessToken);
      setProjects(Array.isArray(list.projects) ? list.projects : []);
      setProjectsDiagnostic(list.diagnostic ?? "");
    } catch (err) {
      setProjects([]);
      setProjectsError(err instanceof Error ? err.message : "Could not list Supabase projects.");
    } finally {
      setProjectsLoading(false);
    }
  }, [accessToken]);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const s = await fetchComposioStatus(accessToken, projectId);
      setStatus(s);
      onBackendChanged(s.project_backend);
      if (s.is_paid && s.connection?.status === "connected") {
        await loadProjects();
      } else {
        setProjects([]);
        setProjectsError("");
        setProjectsDiagnostic("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load database status.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, projectId, onBackendChanged, loadProjects]);

  useEffect(() => {
    if (open || inline) {
      void loadStatus();
    }
  }, [open, inline, projectId, accessToken]);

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
        if (!isSafeOAuthRedirectUrl(res.redirect_url)) {
          throw new Error("Blocked unexpected OAuth redirect URL. Please contact support.");
        }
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

  async function handleManualBind(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await bindSupabaseProject(accessToken, {
        project_id: projectId,
        manual: true,
        supabase_url: manualUrl.trim(),
        supabase_project_name: manualName.trim() || undefined,
        supabase_anon_key: manualKey.trim(),
        project_title: projectTitle,
        project_description: projectDescription,
        project_files: projectFiles,
        sync_local_project: true,
      });
      setManualUrl("");
      setManualName("");
      setManualKey("");
      setManualOpen(false);
      onBackendChanged(res.backend);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not bind Supabase credentials.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnbind() {
    setBusy(true);
    setError("");
    try {
      await unbindSupabaseProject(accessToken, projectId);
      onBackendChanged(null);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not unbind project.");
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
      setProjectsError("");
      setProjectsDiagnostic("");
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Disconnect failed.");
    } finally {
      setBusy(false);
    }
  }

  const connStatus = status?.connection?.status;
  const connSubtitle =
    connStatus === "connected"
      ? `Connected${status?.connection?.is_mock ? " (Sandbox)" : ""}`
      : connStatus === "pending"
        ? "Authorization pending — finish signing in or refresh status"
        : connStatus === "error"
          ? "Connection expired or failed — please reconnect"
          : "Not connected yet";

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
              flexWrap: "wrap",
              gap: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>Composio Supabase Account</div>
              <div style={{ fontSize: 12, color: connStatus === "error" ? "var(--danger)" : "var(--muted)" }}>
                {connSubtitle}
              </div>
            </div>
            {connStatus === "connected" ? (
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={loadStatus}
                  disabled={busy || projectsLoading}
                  title="Refresh connection & projects"
                >
                  <RefreshCw size={13} />
                </button>
                <button type="button" className="btn btn-sm" onClick={handleDisconnect} disabled={busy}>
                  <Unlink size={13} />
                  Disconnect
                </button>
              </div>
            ) : connStatus === "pending" ? (
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="btn btn-sm" onClick={loadStatus} disabled={busy}>
                  <RefreshCw size={13} />
                  Refresh Status
                </button>
                <button type="button" className="btn btn-lime btn-sm" onClick={handleConnect} disabled={busy}>
                  <Database size={13} />
                  {busy ? "Connecting…" : "Reconnect"}
                </button>
              </div>
            ) : (
              <button type="button" className="btn btn-lime" onClick={handleConnect} disabled={busy}>
                <Database size={14} />
                {busy ? "Connecting…" : connStatus === "error" ? "Reconnect Supabase" : "Connect Supabase via Composio"}
              </button>
            )}
          </div>

          {connStatus === "connected" && (
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>
                  Bind a Supabase Project to this App
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={loadProjects}
                  disabled={projectsLoading || busy}
                  title="Reload projects"
                >
                  <RefreshCw size={12} className={projectsLoading ? "spin" : ""} />
                  Refresh
                </button>
              </div>

              {projectsLoading ? (
                <p style={{ fontSize: 12.5, color: "var(--muted)", margin: "6px 0" }}>
                  Loading available Supabase projects…
                </p>
              ) : projectsError ? (
                <div
                  className="sql-err"
                  style={{ display: "flex", flexDirection: "column", gap: 10, padding: 12, borderRadius: 12 }}
                >
                  <div>{projectsError}</div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-sm" onClick={loadProjects} disabled={busy}>
                      <RefreshCw size={12} />
                      Retry
                    </button>
                    <button type="button" className="btn btn-sm btn-lime" onClick={handleConnect} disabled={busy}>
                      <Database size={12} />
                      Reconnect Supabase
                    </button>
                  </div>
                </div>
              ) : projects.length === 0 ? (
                <div
                  className="sql-warn"
                  style={{ display: "flex", flexDirection: "column", gap: 10, padding: 12, borderRadius: 12 }}
                >
                  <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
                    <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>
                      {projectsDiagnostic ||
                        "No Supabase projects were found for the connected account/organization. Make sure you authorized an organization with existing projects, or connect manually below."}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-sm" onClick={loadProjects} disabled={busy}>
                      <RefreshCw size={12} />
                      Refresh Projects
                    </button>
                    <button type="button" className="btn btn-sm btn-lime" onClick={handleConnect} disabled={busy}>
                      <Database size={12} />
                      Reconnect / Switch Org
                    </button>
                  </div>
                </div>
              ) : (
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
              )}
            </div>
          )}

          {status.project_backend && (
            <div style={{ padding: 14, borderRadius: 14, border: "1px solid var(--border)", background: "var(--bg)", display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13.5 }}>{status.project_backend.supabase_project_name}</strong>
                    <span className="pill-badge live">
                      {status.project_backend.connection_id === null ? "Manual Key" : "Composio OAuth"}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)", fontFamily: "JetBrains Mono, monospace", marginTop: 2 }}>
                    {status.project_backend.supabase_url}
                  </div>
                </div>
                <button type="button" className="btn btn-sm" onClick={handleUnbind} disabled={busy}>
                  <Unlink size={12} />
                  Unbind Project
                </button>
              </div>

              <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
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
                    {status.project_backend.connection_id === null
                      ? 'Manual connection active. Ask Openmi to generate Auth + SQL migrations, then copy the generated SQL into your Supabase SQL Editor.'
                      : 'No tables provisioned yet. Ask Openmi to build a full-stack feature (e.g. "Add user login and a saved bookmarks table") to generate SQL + RLS migrations.'}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Collapsible Manual URL + Anon Key Connection */}
          <div style={{ borderRadius: 14, border: "1px solid var(--border)", background: "var(--bg)", overflow: "hidden" }}>
            <button
              type="button"
              onClick={() => setManualOpen((v) => !v)}
              style={{
                width: "100%",
                padding: "11px 14px",
                background: "transparent",
                border: "none",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                cursor: "pointer",
                fontSize: 12.5,
                fontWeight: 600,
                color: "var(--ink-2)",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                <KeyRound size={14} style={{ color: "var(--pink)" }} />
                Or connect manually with Project URL + Anon Key
              </span>
              {manualOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>

            {manualOpen && (
              <form
                onSubmit={handleManualBind}
                style={{ padding: "0 14px 14px", display: "flex", flexDirection: "column", gap: 10, borderTop: "1px solid var(--border)" }}
              >
                <div className="sql-warn" style={{ marginTop: 10, fontSize: 12 }}>
                  Never paste a <code>service_role</code> or <code>sb_secret_</code> key — this key is embedded in client JS. Manual connections support Auth &amp; client DB queries; use Composio OAuth above for 1-click SQL migrations.
                </div>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span style={{ fontWeight: 600 }}>Supabase Project URL</span>
                  <input
                    className="field-input"
                    type="url"
                    required
                    value={manualUrl}
                    onChange={(e) => setManualUrl(e.target.value)}
                    placeholder="https://abcdefghijklmnop.supabase.co"
                    disabled={busy}
                  />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span style={{ fontWeight: 600 }}>Project Name (optional)</span>
                  <input
                    className="field-input"
                    type="text"
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="My Production DB"
                    disabled={busy}
                  />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span style={{ fontWeight: 600 }}>Anon / Publishable Key</span>
                  <input
                    className="field-input"
                    type="text"
                    required
                    value={manualKey}
                    onChange={(e) => setManualKey(e.target.value)}
                    placeholder="sb_publishable_... or eyJ..."
                    disabled={busy}
                  />
                </label>

                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="submit"
                    className="btn btn-sm btn-primary"
                    disabled={busy || !manualUrl.trim() || !manualKey.trim()}
                  >
                    {busy ? "Binding…" : "Bind Project Manually"}
                  </button>
                </div>
              </form>
            )}
          </div>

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
