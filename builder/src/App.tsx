import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Code2, Eye, LogIn, Sparkles } from "lucide-react";
import { supabase } from "./lib/supabase";
import {
  executeSqlMigration,
  fetchComposioStatus,
  fetchCreditsStatus,
  remixPublishedSite,
  streamBuilderChat,
} from "./lib/builderApi";
import { PREVIEW_BRIDGE_SOURCE } from "./lib/previewBridge";
import { STARTER_TEMPLATES, type StarterTemplate } from "./lib/templates";
import type {
  BuilderProject,
  BuilderVersion,
  ChatMessage,
  CreditsStatus,
  PreviewLogEntry,
  ProjectBackendBinding,
  ProjectFiles,
  PublishedSite,
  SqlProposal,
  ThemeMode,
  ViewportMode,
} from "./lib/types";
import { TopBar } from "./components/TopBar";
import { ChatPanel } from "./components/ChatPanel";
import { PreviewPane } from "./components/PreviewPane";
import { CodeWorkspace } from "./components/CodeWorkspace";
import { TemplateModal } from "./components/TemplateModal";
import { PublishModal } from "./components/PublishModal";
import { DatabaseDrawer } from "./components/DatabaseDrawer";

const THEME_STORAGE_KEY = "openmi_builder_theme";
const LOCAL_PROJECTS_KEY = "openmi_builder_local_projects_v1";
const MAX_AUTO_HEAL_ATTEMPTS = 2;

function createLocalFallbackProject(userId: string, tpl: StarterTemplate = STARTER_TEMPLATES[0]): BuilderProject {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    user_id: userId,
    title: tpl.name,
    description: tpl.description,
    files: { ...tpl.files },
    active_version_number: 1,
    template_id: tpl.id,
    is_fullstack: false,
    created_at: now,
    updated_at: now,
  };
}

function stripProtocolBlocks(text: string): string {
  return text
    .replace(/<<<FILE\s+path="[^"]+">>>[\s\S]*?(?:<<<END_FILE>>>|$)/g, "")
    .replace(/<<<SQL_MIGRATION\s+title="[^"]+">>>[\s\S]*?(?:<<<END_SQL_MIGRATION>>>|$)/g, "")
    .trim();
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY) as ThemeMode | null;
    return saved && ["light", "dusk", "dark", "oled"].includes(saved) ? saved : "light";
  });

  const [projects, setProjects] = useState<BuilderProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>("");
  const [versions, setVersions] = useState<BuilderVersion[]>([]);
  const [publishedSite, setPublishedSite] = useState<PublishedSite | null>(null);
  const [credits, setCredits] = useState<CreditsStatus | null>(null);
  const [backend, setBackend] = useState<ProjectBackendBinding | null>(null);

  const [stageTab, setStageTab] = useState<"preview" | "code">("preview");
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [reloadKey, setReloadKey] = useState(0);
  const [logs, setLogs] = useState<PreviewLogEntry[]>([]);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [autoHealEnabled, setAutoHealEnabled] = useState(true);

  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [databaseOpen, setDatabaseOpen] = useState(false);
  const [bannerToast, setBannerToast] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const autoHealCountRef = useRef(0);
  const justGeneratedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null;

  // Apply 4-mode theme
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  // Auth listener
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session ?? null);
      setAuthReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_ev, nextSession) => {
      setSession(nextSession ?? null);
      setAuthReady(true);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  // Load projects, credits, and handle ?remix=<slug> / ?supabase=connected
  useEffect(() => {
    if (!session?.user) return;
    let cancelled = false;

    async function bootstrap() {
      const token = session!.access_token;
      const userId = session!.user.id;

      // 1. Load credits
      fetchCreditsStatus(token)
        .then((c) => {
          if (!cancelled) setCredits(c);
        })
        .catch(() => {});

      // 2. Check URL params (?remix=slug or ?supabase=connected)
      const params = new URLSearchParams(window.location.search);
      const remixSlug = (params.get("remix") ?? "").trim().toLowerCase();
      const supabaseParam = (params.get("supabase") ?? "").trim().toLowerCase();

      if (supabaseParam === "connected") {
        setDatabaseOpen(true);
        setBannerToast("Supabase connected via Composio OAuth! Pick a project to bind.");
        window.history.replaceState({}, "", "/build");
      }

      // 3. Handle Remix clone if requested
      let remixedProjectId = "";
      if (remixSlug) {
        try {
          setBannerToast(`Cloning ${remixSlug}.openmi.space into your workspace…`);
          const res = await remixPublishedSite(token, remixSlug);
          remixedProjectId = res.project.id;
          setBannerToast(`Remixed ${remixSlug}.openmi.space!`);
          window.history.replaceState({}, "", "/build");
        } catch (err) {
          setBannerToast(err instanceof Error ? err.message : "Could not remix site.");
        }
      }

      // 4. Load user's builder_projects from Supabase (or local fallback if table not migrated yet)
      const { data: dbProjects, error: dbErr } = await supabase
        .from("builder_projects")
        .select("*")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false })
        .limit(30);

      if (cancelled) return;

      if (!dbErr && Array.isArray(dbProjects) && dbProjects.length > 0) {
        setProjects(dbProjects as BuilderProject[]);
        setActiveProjectId(remixedProjectId || dbProjects[0].id);
        return;
      }

      if (!dbErr && Array.isArray(dbProjects) && dbProjects.length === 0) {
        const starter = STARTER_TEMPLATES[0];
        const { data: created } = await supabase
          .from("builder_projects")
          .insert({
            user_id: userId,
            title: starter.name,
            description: starter.description,
            files: starter.files,
            active_version_number: 1,
            template_id: starter.id,
          })
          .select("*")
          .single();

        if (!cancelled && created) {
          setProjects([created as BuilderProject]);
          setActiveProjectId(created.id);
          return;
        }
      }

      // Local fallback when DB migrations aren't pushed yet
      try {
        const raw = localStorage.getItem(LOCAL_PROJECTS_KEY);
        const parsed = raw ? (JSON.parse(raw) as BuilderProject[]) : [];
        if (parsed.length > 0) {
          setProjects(parsed);
          setActiveProjectId(parsed[0].id);
          return;
        }
      } catch {
        // ignore
      }
      const fallback = createLocalFallbackProject(userId);
      setProjects([fallback]);
      setActiveProjectId(fallback.id);
    }

    bootstrap();
    return () => {
      cancelled = true;
    };
  }, [session?.user?.id]);

  // Load versions, published site, and Composio backend when active project changes
  useEffect(() => {
    if (!session || !activeProject?.id) return;
    let cancelled = false;

    async function loadProjectDetails() {
      const pid = activeProject!.id;

      const [{ data: vers }, { data: pub }] = await Promise.all([
        supabase
          .from("builder_versions")
          .select("*")
          .eq("project_id", pid)
          .order("version_number", { ascending: false })
          .limit(20),
        supabase
          .from("published_sites")
          .select("*")
          .eq("project_id", pid)
          .maybeSingle(),
      ]);

      if (!cancelled) {
        setVersions((vers as BuilderVersion[]) ?? []);
        setPublishedSite((pub as PublishedSite) ?? null);
      }

      try {
        const comp = await fetchComposioStatus(session!.access_token, pid);
        if (!cancelled) {
          setBackend(comp.project_backend);
        }
      } catch {
        if (!cancelled) setBackend(null);
      }
    }

    loadProjectDetails();
    return () => {
      cancelled = true;
    };
  }, [session?.access_token, activeProject?.id]);

  // Persist local project changes (debounced) to Supabase & localStorage
  const persistProjectFiles = useCallback(
    (projectId: string, nextFiles: ProjectFiles, nextVersionNumber?: number) => {
      setProjects((prev) => {
        const updated = prev.map((p) =>
          p.id === projectId
            ? {
                ...p,
                files: nextFiles,
                active_version_number: nextVersionNumber ?? p.active_version_number,
                updated_at: new Date().toISOString(),
              }
            : p,
        );
        try {
          localStorage.setItem(LOCAL_PROJECTS_KEY, JSON.stringify(updated));
        } catch {
          // ignore
        }
        return updated;
      });

      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(async () => {
        await supabase
          .from("builder_projects")
          .update({
            files: nextFiles,
            ...(nextVersionNumber ? { active_version_number: nextVersionNumber } : {}),
            updated_at: new Date().toISOString(),
          })
          .eq("id", projectId);
      }, 600);
    },
    [],
  );

  // Save a checkpoint version
  const saveCheckpoint = useCallback(
    async (project: BuilderProject, prompt: string, files: ProjectFiles) => {
      if (!session?.user) return;
      const nextNum = (versions[0]?.version_number ?? project.active_version_number ?? 0) + 1;
      const summary = prompt.slice(0, 90);
      const { data } = await supabase
        .from("builder_versions")
        .insert({
          project_id: project.id,
          user_id: session.user.id,
          version_number: nextNum,
          prompt,
          summary,
          files,
        })
        .select("*")
        .single();

      if (data) {
        setVersions((prev) => [data as BuilderVersion, ...prev]);
      } else {
        setVersions((prev) => [
          {
            id: crypto.randomUUID(),
            project_id: project.id,
            version_number: nextNum,
            prompt,
            summary,
            files,
            created_at: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
      persistProjectFiles(project.id, files, nextNum);
    },
    [session?.user, versions, persistProjectFiles],
  );

  // Core AI generation & self-healing runner
  const runGeneration = useCallback(
    async (
      promptText: string,
      autoFixError: { message: string; stack?: string; source?: string } | null = null,
    ) => {
      if (!session || !activeProject || isGenerating) return;

      const isAutoFix = Boolean(autoFixError);
      if (!isAutoFix) {
        autoHealCountRef.current = 0;
      }

      const userMsgId = crypto.randomUUID();
      const assistantMsgId = crypto.randomUUID();

      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: "user",
          content: isAutoFix
            ? `Auto-fixing runtime error: ${autoFixError!.message}`
            : promptText,
          timestamp: new Date().toISOString(),
          isAutoFix,
        },
        {
          id: assistantMsgId,
          role: "assistant",
          content: "",
          timestamp: new Date().toISOString(),
          filesUpdated: [],
          sqlProposals: [],
        },
      ]);

      setIsGenerating(true);
      setStatusText(isAutoFix ? "Self-healing error…" : "Generating app…");
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      let workingFiles: ProjectFiles = { ...activeProject.files };
      const updatedPaths: string[] = [];
      const proposals: SqlProposal[] = [];
      let rawText = "";

      try {
        const history = messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .slice(-6)
          .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

        await streamBuilderChat({
          accessToken: session.access_token,
          projectId: activeProject.id,
          prompt: promptText,
          messages: history,
          files: workingFiles,
          autoFixError,
          supabaseBackend: backend,
          signal: ctrl.signal,
          onStatus: (msg) => setStatusText(msg),
          onTextDelta: (delta) => {
            rawText += delta;
            const visible = stripProtocolBlocks(rawText) || "Writing code…";
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, content: visible } : m)),
            );
          },
          onFileUpdate: (path, content) => {
            workingFiles = { ...workingFiles, [path]: content };
            if (!updatedPaths.includes(path)) updatedPaths.push(path);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, filesUpdated: [...updatedPaths] } : m,
              ),
            );
          },
          onSqlProposal: (title, sql) => {
            proposals.push({
              id: crypto.randomUUID(),
              title,
              sql,
              status: "pending",
            });
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, sqlProposals: [...proposals] } : m,
              ),
            );
          },
        });

        if (updatedPaths.length > 0) {
          justGeneratedRef.current = true;
          setLogs([]);
          await saveCheckpoint(
            activeProject,
            isAutoFix ? `Auto-fix: ${autoFixError!.message}` : promptText,
            workingFiles,
          );
          setReloadKey((k) => k + 1);
        }

        // Refresh credits badge after generation
        fetchCreditsStatus(session.access_token)
          .then((c) => setCredits(c))
          .catch(() => {});
      } catch (err) {
        if ((err as Error)?.name !== "AbortError") {
          const msg = err instanceof Error ? err.message : "Generation failed.";
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, content: `Error: ${msg}` } : m,
            ),
          );
        }
      } finally {
        setIsGenerating(false);
        setStatusText("");
        abortRef.current = null;
      }
    },
    [session, activeProject, isGenerating, messages, backend, saveCheckpoint],
  );

  // Listen for runtime errors from the sandboxed preview iframe -> trigger self-healing loop!
  useEffect(() => {
    function handleMessage(ev: MessageEvent) {
      const data = ev.data;
      if (!data || data.__openmi !== PREVIEW_BRIDGE_SOURCE) return;

      const entry: PreviewLogEntry = {
        id: crypto.randomUUID(),
        level: data.level === "error" || data.level === "warn" ? data.level : "log",
        message: String(data.message || ""),
        stack: data.stack ? String(data.stack) : undefined,
        source: data.source ? String(data.source) : undefined,
        timestamp: new Date().toISOString(),
      };

      setLogs((prev) => [...prev.slice(-60), entry]);

      if (
        entry.level === "error" &&
        autoHealEnabled &&
        justGeneratedRef.current &&
        !isGenerating &&
        autoHealCountRef.current < MAX_AUTO_HEAL_ATTEMPTS
      ) {
        justGeneratedRef.current = false;
        autoHealCountRef.current += 1;
        runGeneration("", {
          message: entry.message,
          stack: entry.stack,
          source: entry.source,
        });
      }
    }

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [autoHealEnabled, isGenerating, runGeneration]);

  // Create new project from starter template
  async function handleSelectTemplate(tpl: StarterTemplate) {
    if (!session?.user) return;
    setTemplatesOpen(false);
    setMessages([]);
    setLogs([]);

    const { data: created } = await supabase
      .from("builder_projects")
      .insert({
        user_id: session.user.id,
        title: tpl.name,
        description: tpl.description,
        files: tpl.files,
        active_version_number: 1,
        template_id: tpl.id,
      })
      .select("*")
      .single();

    const project = (created as BuilderProject) || createLocalFallbackProject(session.user.id, tpl);
    setProjects((prev) => [project, ...prev]);
    setActiveProjectId(project.id);
    setPublishedSite(null);
    setReloadKey((k) => k + 1);
  }

  // Apply SQL migration against user's own Supabase project via Composio
  async function handleApplySql(messageId: string, proposal: SqlProposal) {
    if (!session || !activeProject) return;

    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? {
              ...m,
              sqlProposals: m.sqlProposals?.map((p) =>
                p.id === proposal.id ? { ...p, status: "applying", errorMessage: undefined } : p,
              ),
            }
          : m,
      ),
    );

    try {
      const res = await executeSqlMigration(session.access_token, activeProject.id, proposal.sql);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                sqlProposals: m.sqlProposals?.map((p) =>
                  p.id === proposal.id ? { ...p, status: "applied", warnings: res.warnings } : p,
                ),
              }
            : m,
        ),
      );
      setBackend((prev) => (prev ? { ...prev, schema_snapshot: res.schema_snapshot } : prev));
      setBannerToast(
        `SQL migration applied${res.mock_mode ? " (Sandbox)" : ""}: ${res.tables_created.join(", ") || "success"}`,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "SQL execution failed.";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                sqlProposals: m.sqlProposals?.map((p) =>
                  p.id === proposal.id ? { ...p, status: "failed", errorMessage: errMsg } : p,
                ),
              }
            : m,
        ),
      );
    }
  }

  if (!authReady) {
    return (
      <div className="auth-gate">
        <div className="auth-card">
          <p style={{ margin: 0, color: "var(--muted)" }}>Loading Openmi Builder…</p>
        </div>
      </div>
    );
  }

  if (!session) {
    const nextUrl = encodeURIComponent(window.location.pathname + window.location.search);
    return (
      <div className="auth-gate">
        <div className="auth-card">
          <Sparkles size={32} style={{ color: "var(--pink-ink)", marginBottom: 12 }} />
          <h1 style={{ fontFamily: "Newsreader, Georgia, serif", fontSize: 28, margin: "0 0 10px" }}>
            Openmi Builder
          </h1>
          <p style={{ margin: "0 0 22px", fontSize: 14, color: "var(--muted)", lineHeight: 1.55 }}>
            Sign in with your Openmi account to generate live apps with your 1M free starter quota, publish to <code>&lt;slug&gt;.openmi.space</code>, or remix community apps.
          </p>
          <a href={`/login?next=${nextUrl}`} className="btn btn-primary" style={{ width: "100%" }}>
            <LogIn size={15} />
            Sign in to Build
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="builder-shell">
      <TopBar
        projects={projects}
        activeProject={activeProject}
        onSelectProject={(id) => {
          setActiveProjectId(id);
          setMessages([]);
          setLogs([]);
          setReloadKey((k) => k + 1);
        }}
        onOpenTemplates={() => setTemplatesOpen(true)}
        onOpenPublish={() => setPublishOpen(true)}
        onOpenDatabase={() => setDatabaseOpen(true)}
        theme={theme}
        onThemeChange={setTheme}
        credits={credits}
        publishedSite={publishedSite}
        backend={backend}
      />

      {bannerToast && (
        <div
          style={{
            padding: "7px 14px",
            background: "var(--ok-soft)",
            color: "var(--ok)",
            borderBottom: "1px solid var(--border)",
            fontSize: 12.5,
            fontWeight: 600,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span>{bannerToast}</span>
          <button
            type="button"
            onClick={() => setBannerToast("")}
            style={{ border: "none", background: "transparent", cursor: "pointer", fontWeight: 700 }}
          >
            ×
          </button>
        </div>
      )}

      {activeProject && (
        <div className="workspace-grid">
          <ChatPanel
            messages={messages}
            versions={versions}
            activeVersionNumber={activeProject.active_version_number}
            remixedFromSlug={activeProject.remixed_from_slug}
            isGenerating={isGenerating}
            statusText={statusText}
            autoHealEnabled={autoHealEnabled}
            onToggleAutoHeal={setAutoHealEnabled}
            backend={backend}
            onSendPrompt={(p) => runGeneration(p, null)}
            onStopGeneration={() => abortRef.current?.abort()}
            onRestoreVersion={(v) => {
              persistProjectFiles(activeProject.id, v.files, v.version_number);
              setReloadKey((k) => k + 1);
              setBannerToast(`Restored Checkpoint v${v.version_number}`);
            }}
            onApplySql={handleApplySql}
            onAutoFixSqlError={(sql, errorMessage) =>
              runGeneration("", {
                message: `Postgres SQL Migration Error: ${errorMessage}`,
                source: "composio-supabase",
                stack: sql,
              })
            }
          />

          <section className="stage-pane">
            <div className="stage-toolbar">
              <div className="theme-seg">
                <button
                  type="button"
                  className={stageTab === "preview" ? "active" : ""}
                  onClick={() => setStageTab("preview")}
                >
                  <Eye size={13} style={{ verticalAlign: "middle", marginRight: 4 }} />
                  Preview
                </button>
                <button
                  type="button"
                  className={stageTab === "code" ? "active" : ""}
                  onClick={() => setStageTab("code")}
                >
                  <Code2 size={13} style={{ verticalAlign: "middle", marginRight: 4 }} />
                  Code ({Object.keys(activeProject.files).length})
                </button>
              </div>

              <div style={{ fontSize: 12, color: "var(--muted)", fontFamily: "JetBrains Mono, monospace" }}>
                {publishedSite?.is_published
                  ? `https://${publishedSite.slug}.openmi.space`
                  : "Draft · Not published"}
              </div>
            </div>

            {stageTab === "preview" ? (
              <PreviewPane
                files={activeProject.files}
                reloadKey={reloadKey}
                viewport={viewport}
                onViewportChange={setViewport}
                onReload={() => {
                  setLogs([]);
                  setReloadKey((k) => k + 1);
                }}
                logs={logs}
                onClearLogs={() => setLogs([])}
                onManualAutoFix={(err) =>
                  runGeneration("", {
                    message: err.message,
                    stack: err.stack,
                    source: err.source,
                  })
                }
                isGenerating={isGenerating}
              />
            ) : (
              <CodeWorkspace
                files={activeProject.files}
                projectTitle={activeProject.title}
                onChangeFile={(path, content) => {
                  const next = { ...activeProject.files, [path]: content };
                  persistProjectFiles(activeProject.id, next);
                }}
                onAddFile={(path) => {
                  if (activeProject.files[path] !== undefined) return;
                  const next = { ...activeProject.files, [path]: "" };
                  persistProjectFiles(activeProject.id, next);
                }}
                onDeleteFile={(path) => {
                  if (path === "index.html") return;
                  const next = { ...activeProject.files };
                  delete next[path];
                  persistProjectFiles(activeProject.id, next);
                }}
              />
            )}
          </section>
        </div>
      )}

      <TemplateModal
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onSelect={handleSelectTemplate}
      />

      {activeProject && (
        <>
          <PublishModal
            open={publishOpen}
            onClose={() => setPublishOpen(false)}
            accessToken={session.access_token}
            project={activeProject}
            publishedSite={publishedSite}
            onPublished={(s) => setPublishedSite(s)}
          />

          <DatabaseDrawer
            open={databaseOpen}
            onClose={() => setDatabaseOpen(false)}
            accessToken={session.access_token}
            projectId={activeProject.id}
            onBackendChanged={(b) => setBackend(b)}
          />
        </>
      )}
    </div>
  );
}
