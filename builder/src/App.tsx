import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Analytics } from "@vercel/analytics/react";
import { ArrowLeft, Code2, Database, Eye, LogIn, MessageSquare, Sparkles } from "lucide-react";
import { supabase } from "./lib/supabase";
import {
  executeSqlMigration,
  fetchComposioStatus,
  fetchCreditsStatus,
  remixPublishedSite,
  streamBuilderChat,
} from "./lib/builderApi";
import {
  clearBuilderLocalCache,
  readLocalMessages,
  readLocalProjects,
  writeLocalMessages,
  writeLocalProjects,
} from "./lib/localCache";
import { PREVIEW_BRIDGE_SOURCE } from "./lib/previewBridge";
import type { StarterTemplate } from "./lib/templates";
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
import { TopBar, type StageTab } from "./components/TopBar";
import { ChatPanel } from "./components/ChatPanel";
import { PreviewPane } from "./components/PreviewPane";
import { CodeWorkspace } from "./components/CodeWorkspace";
import { TemplateModal } from "./components/TemplateModal";
import { PublishModal } from "./components/PublishModal";
import { DatabaseDrawer } from "./components/DatabaseDrawer";
import { HomeView } from "./components/HomeView";
import { ProjectSidebar } from "./components/ProjectSidebar";

const THEME_STORAGE_KEY = "openmi_builder_theme";
const MAX_SAVED_MESSAGES = 100;
const MAX_AUTO_HEAL_ATTEMPTS = 2;

function loadProjectMessages(project: BuilderProject | null): ChatMessage[] {
  if (!project) return [];
  if (Array.isArray(project.messages) && project.messages.length > 0) {
    return project.messages;
  }
  return readLocalMessages(project.user_id, project.id);
}

function createLocalEmptyProject(userId: string, title = "Untitled Project"): BuilderProject {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    user_id: userId,
    title,
    description: "",
    files: {},
    messages: [],
    active_version_number: 0,
    template_id: null,
    is_fullstack: false,
    created_at: now,
    updated_at: now,
  };
}

function createLocalTemplateProject(userId: string, tpl: StarterTemplate): BuilderProject {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    user_id: userId,
    title: tpl.name,
    description: tpl.description,
    files: { ...tpl.files },
    messages: [],
    active_version_number: 1,
    template_id: tpl.id,
    is_fullstack: false,
    created_at: now,
    updated_at: now,
  };
}

function deriveProjectTitle(prompt: string): string {
  const clean = prompt.replace(/^\[[^\]]+\]\s*/, "").replace(/\s+/g, " ").trim();
  if (!clean) return "Untitled Project";
  return clean.length > 40 ? `${clean.slice(0, 38)}…` : clean;
}

function stripProtocolBlocks(text: string): string {
  return text
    .replace(/<<<FILE\s+path=["'][^"']+["']\s*>>>[\s\S]*?(?:<<<END_FILE>>>|$)/g, "")
    .replace(/<<<SQL_MIGRATION\s+title=["'][^"']+["']\s*>>>[\s\S]*?(?:<<<END_SQL_MIGRATION>>>|$)/g, "")
    .trim();
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY) as ThemeMode | null;
    return saved && ["light", "dusk", "dark", "oled"].includes(saved) ? saved : "dark";
  });

  const [view, setView] = useState<"home" | "workspace">("home");
  const [homeFilter, setHomeFilter] = useState<"home" | "all" | "published">("home");
  const [projects, setProjects] = useState<BuilderProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [publishedProjectIds, setPublishedProjectIds] = useState<Set<string>>(() => new Set());
  const [activeProjectId, setActiveProjectId] = useState<string>("");
  const [versions, setVersions] = useState<BuilderVersion[]>([]);
  const [publishedSite, setPublishedSite] = useState<PublishedSite | null>(null);
  const [credits, setCredits] = useState<CreditsStatus | null>(null);
  const [backend, setBackend] = useState<ProjectBackendBinding | null>(null);

  const [stageTab, setStageTab] = useState<StageTab>("preview");
  const [mobilePane, setMobilePane] = useState<"chat" | "stage">("chat");
  const [selectedCodeFile, setSelectedCodeFile] = useState<string | null>(null);
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [reloadKey, setReloadKey] = useState(0);
  const [logs, setLogs] = useState<PreviewLogEntry[]>([]);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [autoHealEnabled, setAutoHealEnabled] = useState(true);

  const [chatWidth, setChatWidth] = useState(390);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  const [sidebarDrawerOpen, setSidebarDrawerOpen] = useState(false);
  const [checkpointsOpen, setCheckpointsOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [bannerToast, setBannerToast] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const autoHealCountRef = useRef(0);
  const justGeneratedRef = useRef(false);
  const saveTimersRef = useRef<Map<string, number>>(new Map());
  const pendingPromptRef = useRef<{ projectId: string; prompt: string } | null>(null);
  const activeProjectIdRef = useRef<string>("");
  activeProjectIdRef.current = activeProjectId;
  const userIdRef = useRef<string>("");
  userIdRef.current = session?.user?.id ?? "";
  const hydratedProjectIdRef = useRef<string>("");
  const projectsRef = useRef<BuilderProject[]>([]);
  projectsRef.current = projects;
  const pendingLogsRef = useRef<PreviewLogEntry[]>([]);
  const logFlushTimerRef = useRef<number | null>(null);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  // Apply 4-mode theme
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  // Cleanup per-project save timers and log flush timer on unmount
  useEffect(() => {
    return () => {
      for (const timer of saveTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      saveTimersRef.current.clear();
      if (logFlushTimerRef.current !== null) {
        window.clearTimeout(logFlushTimerRef.current);
      }
    };
  }, []);

  // Close sidebar drawer on Escape
  useEffect(() => {
    if (!sidebarDrawerOpen) return;
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === "Escape") setSidebarDrawerOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarDrawerOpen]);

  // Auth listener
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session ?? null);
      setAuthReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((ev, nextSession) => {
      if (ev === "SIGNED_OUT") {
        abortRef.current?.abort();
        for (const timer of saveTimersRef.current.values()) {
          window.clearTimeout(timer);
        }
        saveTimersRef.current.clear();
        hydratedProjectIdRef.current = "";
        clearBuilderLocalCache();
        setProjects([]);
        setPublishedProjectIds(new Set());
        setActiveProjectId("");
        setMessages([]);
        setVersions([]);
        setPublishedSite(null);
        setBackend(null);
        setCredits(null);
        setHomeFilter("home");
        setView("home");
        setSidebarDrawerOpen(false);
      }
      setSession(nextSession ?? null);
      setAuthReady(true);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  // Resizable split pane drag listener
  useEffect(() => {
    if (!isDraggingSplit) return;
    function onMove(ev: MouseEvent) {
      const next = Math.min(620, Math.max(300, ev.clientX));
      setChatWidth(next);
    }
    function onUp() {
      setIsDraggingSplit(false);
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isDraggingSplit]);

  // Load projects, credits, and handle ?remix=<slug> / ?supabase=connected|error
  useEffect(() => {
    if (!session?.user) {
      setProjectsLoading(false);
      return;
    }
    let cancelled = false;
    setProjectsLoading(true);

    async function bootstrap() {
      const token = session!.access_token;
      const userId = session!.user.id;

      fetchCreditsStatus(token)
        .then((c) => {
          if (!cancelled) setCredits(c);
        })
        .catch(() => {});

      const params = new URLSearchParams(window.location.search);
      const remixSlug = (params.get("remix") ?? "").trim().toLowerCase();
      const supabaseParam = (params.get("supabase") ?? "").trim().toLowerCase();

      if (supabaseParam === "connected") {
        setStageTab("database");
        setView("workspace");
        setBannerToast("Supabase connected via Composio OAuth! Pick a project to bind.");
        window.history.replaceState({}, "", "/build");
      } else if (supabaseParam === "pending") {
        setStageTab("database");
        setView("workspace");
        setBannerToast("Supabase authorization is still pending. Click Refresh Status in the Database tab.");
        window.history.replaceState({}, "", "/build");
      } else if (supabaseParam === "error") {
        setStageTab("database");
        setView("workspace");
        setBannerToast("Supabase OAuth connection failed or was canceled. Please try again.");
        window.history.replaceState({}, "", "/build");
      }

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

      const [{ data: dbProjects, error: dbErr }, { data: pubRows }] = await Promise.all([
        supabase
          .from("builder_projects")
          .select("*")
          .eq("user_id", userId)
          .order("updated_at", { ascending: false })
          .limit(30),
        supabase
          .from("published_sites")
          .select("project_id")
          .eq("user_id", userId)
          .eq("is_published", true),
      ]);

      if (cancelled) return;

      if (Array.isArray(pubRows)) {
        setPublishedProjectIds(new Set(pubRows.map((r) => String(r.project_id))));
      }

      const isSupabaseRedirect =
        supabaseParam === "connected" || supabaseParam === "pending" || supabaseParam === "error";

      if (!dbErr && Array.isArray(dbProjects)) {
        const list = dbProjects as BuilderProject[];
        const dbIds = new Set(list.map((p) => p.id));

        // Migrate any local-only projects created while DB was unavailable (strictly scoped to userId)
        try {
          const localList = readLocalProjects(userId);
          const unsynced = localList.filter((p) => !dbIds.has(p.id));
          if (unsynced.length > 0) {
            const rows = unsynced.map((p) => ({
              id: p.id,
              user_id: userId,
              title: p.title || "Untitled Project",
              description: p.description ?? "",
              files: p.files ?? {},
              messages: Array.isArray(p.messages) ? p.messages : [],
              active_version_number: p.active_version_number ?? 0,
              template_id: p.template_id ?? null,
            }));
            const { data: synced } = await supabase
              .from("builder_projects")
              .upsert(rows, { onConflict: "id" })
              .select("*");
            if (Array.isArray(synced) && synced.length > 0) {
              list.unshift(...(synced as BuilderProject[]));
            } else {
              list.unshift(...unsynced);
            }
          }
          writeLocalProjects(userId, list);
        } catch {
          // ignore localStorage parse/sync issues
        }

        if (cancelled) return;
        setProjects(list);
        setProjectsLoading(false);
        if (remixedProjectId) {
          setActiveProjectId(remixedProjectId);
          setView("workspace");
        } else if (isSupabaseRedirect) {
          if (list.length > 0) {
            setActiveProjectId(list[0].id);
            setView("workspace");
          } else if (supabaseParam === "connected") {
            setBannerToast("Supabase connected! Create or open a project to bind your database.");
          }
        }
        return;
      }

      // Local fallback when DB migrations aren't pushed yet (strictly scoped by user_id)
      try {
        const parsed = readLocalProjects(userId);
        setProjects(parsed);
        setProjectsLoading(false);
        if (isSupabaseRedirect) {
          if (parsed.length > 0) {
            setActiveProjectId(parsed[0].id);
            setView("workspace");
          } else if (supabaseParam === "connected") {
            setBannerToast("Supabase connected! Create or open a project to bind your database.");
          }
        }
      } catch {
        setProjects([]);
        setProjectsLoading(false);
      }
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
    const pid = activeProject.id;

    setVersions([]);
    setPublishedSite(null);
    setBackend(null);

    async function loadProjectDetails() {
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

      if (!cancelled && activeProjectIdRef.current === pid) {
        setVersions((vers as BuilderVersion[]) ?? []);
        setPublishedSite((pub as PublishedSite) ?? null);
      }

      try {
        const comp = await fetchComposioStatus(session!.access_token, pid);
        if (!cancelled && activeProjectIdRef.current === pid) {
          setBackend(comp.project_backend);
        }
      } catch {
        if (!cancelled && activeProjectIdRef.current === pid) setBackend(null);
      }
    }

    loadProjectDetails();
    return () => {
      cancelled = true;
    };
  }, [session?.access_token, activeProject?.id]);

  // Persist local project changes (debounced per projectId) to Supabase & user-scoped localStorage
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
        const ownerId =
          updated.find((p) => p.id === projectId)?.user_id || userIdRef.current;
        if (ownerId) {
          writeLocalProjects(ownerId, updated);
        }
        return updated;
      });

      const prevTimer = saveTimersRef.current.get(projectId);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }
      const nextTimer = window.setTimeout(async () => {
        saveTimersRef.current.delete(projectId);
        await supabase
          .from("builder_projects")
          .update({
            files: nextFiles,
            ...(nextVersionNumber ? { active_version_number: nextVersionNumber } : {}),
            updated_at: new Date().toISOString(),
          })
          .eq("id", projectId);
      }, 600);
      saveTimersRef.current.set(projectId, nextTimer);
    },
    [],
  );

  // Persist chat history per project to Supabase (builder_projects.messages) + user-scoped localStorage
  const persistProjectMessages = useCallback(
    (projectId: string, nextMessages: ChatMessage[]) => {
      const trimmed = nextMessages.slice(-MAX_SAVED_MESSAGES);
      setProjects((prev) => {
        const updated = prev.map((p) =>
          p.id === projectId ? { ...p, messages: trimmed } : p,
        );
        const ownerId =
          updated.find((p) => p.id === projectId)?.user_id || userIdRef.current;
        if (ownerId) {
          writeLocalMessages(ownerId, projectId, trimmed);
          writeLocalProjects(ownerId, updated);
        }
        return updated;
      });
      void supabase
        .from("builder_projects")
        .update({
          messages: trimmed,
          updated_at: new Date().toISOString(),
        })
        .eq("id", projectId);
    },
    [],
  );

  // Hydrate saved chat history whenever the active project switches
  useEffect(() => {
    if (!activeProject?.id) return;
    if (hydratedProjectIdRef.current === activeProject.id) return;
    hydratedProjectIdRef.current = activeProject.id;
    setMessages(loadProjectMessages(activeProject));
  }, [activeProject]);

  // Save a checkpoint version (handles unique version races gracefully)
  const saveCheckpoint = useCallback(
    async (project: BuilderProject, prompt: string, files: ProjectFiles) => {
      if (!session?.user) return;
      const projectVersions = versions.filter((v) => v.project_id === project.id);
      const maxLocalVersion = projectVersions.reduce(
        (max, v) => Math.max(max, v.version_number),
        project.active_version_number ?? 0,
      );
      let usedNum = maxLocalVersion + 1;
      const summary = prompt.slice(0, 90);

      let { data, error } = await supabase
        .from("builder_versions")
        .insert({
          project_id: project.id,
          user_id: session.user.id,
          version_number: usedNum,
          prompt,
          summary,
          files,
        })
        .select("*")
        .single();

      if (error && (error.code === "23505" || /duplicate key|unique/i.test(error.message))) {
        const { data: latestRow } = await supabase
          .from("builder_versions")
          .select("version_number")
          .eq("project_id", project.id)
          .order("version_number", { ascending: false })
          .limit(1)
          .maybeSingle();

        usedNum = Math.max(usedNum, Number(latestRow?.version_number ?? 0)) + 1;
        const retry = await supabase
          .from("builder_versions")
          .insert({
            project_id: project.id,
            user_id: session.user.id,
            version_number: usedNum,
            prompt,
            summary,
            files,
          })
          .select("*")
          .single();
        data = retry.data;
        error = retry.error;
      }

      if (error || !data) {
        throw new Error(error?.message || "Failed to save checkpoint version.");
      }

      if (activeProjectIdRef.current === project.id) {
        setVersions((prev) => [data as BuilderVersion, ...prev]);
      }
      persistProjectFiles(project.id, files, usedNum);
    },
    [session?.user, versions, persistProjectFiles],
  );

  // Core AI generation & self-healing runner (strictly isolated to targetProjectId)
  const runGeneration = useCallback(
    async (
      promptText: string,
      autoFixError: { message: string; stack?: string; source?: string } | null = null,
    ) => {
      if (!session || !activeProject || isGenerating) return;

      const targetProject = activeProject;
      const targetProjectId = targetProject.id;
      const isAutoFix = Boolean(autoFixError);
      if (!isAutoFix) {
        autoHealCountRef.current = 0;
      }

      const userMsgId = crypto.randomUUID();
      const assistantMsgId = crypto.randomUUID();

      const userMsg: ChatMessage = {
        id: userMsgId,
        role: "user",
        content: isAutoFix
          ? `Auto-fixing runtime error: ${autoFixError!.message}`
          : promptText,
        timestamp: new Date().toISOString(),
        isAutoFix,
      };
      const assistantMsg: ChatMessage = {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        timestamp: new Date().toISOString(),
        filesUpdated: [],
        sqlProposals: [],
      };

      const baseMessages =
        activeProjectIdRef.current === targetProjectId
          ? messages
          : loadProjectMessages(targetProject);

      let runMessages: ChatMessage[] = [...baseMessages, userMsg, assistantMsg];

      const syncAssistantMessage = (updater: (m: ChatMessage) => ChatMessage) => {
        runMessages = runMessages.map((m) => (m.id === assistantMsgId ? updater(m) : m));
        if (activeProjectIdRef.current === targetProjectId) {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantMsgId ? updater(m) : m)),
          );
        }
      };

      if (activeProjectIdRef.current === targetProjectId) {
        setMessages((prev) => [...prev, userMsg, assistantMsg]);
      }

      setIsGenerating(true);
      setStatusText(isAutoFix ? "Self-healing error…" : "Generating app…");
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      let workingFiles: ProjectFiles = { ...targetProject.files };
      const updatedPaths: string[] = [];
      const proposals: SqlProposal[] = [];
      let rawText = "";

      try {
        const history = baseMessages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .slice(-6)
          .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

        await streamBuilderChat({
          accessToken: session.access_token,
          projectId: targetProjectId,
          prompt: promptText,
          messages: history,
          files: workingFiles,
          autoFixError,
          supabaseBackend: backend,
          signal: ctrl.signal,
          onStatus: (msg) => {
            if (activeProjectIdRef.current === targetProjectId) {
              setStatusText(msg);
            }
          },
          onTextDelta: (delta) => {
            rawText += delta;
            const visible = stripProtocolBlocks(rawText) || "Writing code…";
            syncAssistantMessage((m) => ({ ...m, content: visible }));
          },
          onFileUpdate: (path, content) => {
            workingFiles = { ...workingFiles, [path]: content };
            if (!updatedPaths.includes(path)) updatedPaths.push(path);
            const pathsCopy = [...updatedPaths];
            syncAssistantMessage((m) => ({ ...m, filesUpdated: pathsCopy }));
          },
          onSqlProposal: (title, sql) => {
            proposals.push({
              id: crypto.randomUUID(),
              title,
              sql,
              status: "pending",
            });
            const proposalsCopy = [...proposals];
            syncAssistantMessage((m) => ({ ...m, sqlProposals: proposalsCopy }));
          },
          onWarning: (msg, code) => {
            if (activeProjectIdRef.current === targetProjectId) {
              setBannerToast(msg);
            }
            if (code === "output_truncated") {
              syncAssistantMessage((m) => {
                const base = m.content ? `${m.content}\n\n` : "";
                return { ...m, content: `${base}⚠️ ${msg}` };
              });
            }
          },
        });

        if (updatedPaths.length > 0) {
          // Persist generated files FIRST so a checkpoint error can never discard generated code
          persistProjectFiles(targetProjectId, workingFiles);

          if (activeProjectIdRef.current === targetProjectId) {
            justGeneratedRef.current = true;
            pendingLogsRef.current = [];
            setLogs([]);
          }

          try {
            await saveCheckpoint(
              targetProject,
              isAutoFix ? `Auto-fix: ${autoFixError!.message}` : promptText,
              workingFiles,
            );
          } catch (cpErr) {
            const cpMsg = cpErr instanceof Error ? cpErr.message : "Checkpoint insert failed.";
            console.warn("[openmi-builder] Checkpoint save failed:", cpMsg);
            setBannerToast(`Files saved, but checkpoint snapshot failed: ${cpMsg}`);
          }

          if (activeProjectIdRef.current === targetProjectId) {
            setReloadKey((k) => k + 1);
          }
        }

        fetchCreditsStatus(session.access_token)
          .then((c) => setCredits(c))
          .catch(() => {});
      } catch (err) {
        if ((err as Error)?.name !== "AbortError") {
          const msg = err instanceof Error ? err.message : "Generation failed.";
          syncAssistantMessage((m) => ({ ...m, content: `Error: ${msg}` }));
        }
      } finally {
        persistProjectMessages(targetProjectId, runMessages);
        setIsGenerating(false);
        setStatusText("");
        abortRef.current = null;
      }
    },
    [
      session,
      activeProject,
      isGenerating,
      messages,
      backend,
      persistProjectFiles,
      persistProjectMessages,
      saveCheckpoint,
    ],
  );

  // Trigger queued initial prompt right after creating a project from HomeView
  useEffect(() => {
    const pending = pendingPromptRef.current;
    if (!pending || !activeProject || activeProject.id !== pending.projectId || isGenerating) {
      return;
    }
    pendingPromptRef.current = null;
    runGeneration(pending.prompt, null);
  }, [activeProject, isGenerating, runGeneration]);

  // Listen for runtime errors and batched console logs from the sandboxed preview iframe
  useEffect(() => {
    function flushPendingLogs() {
      logFlushTimerRef.current = null;
      if (pendingLogsRef.current.length === 0) return;
      const batch = pendingLogsRef.current.splice(0, 60);
      setLogs((prev) => [...prev, ...batch].slice(-60));
    }

    function processEntry(entry: PreviewLogEntry) {
      if (entry.level === "error") {
        setLogs((prev) => [...prev.slice(-59), entry]);
        if (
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
      } else {
        pendingLogsRef.current.push(entry);
        if (pendingLogsRef.current.length > 60) {
          pendingLogsRef.current = pendingLogsRef.current.slice(-60);
        }
        if (logFlushTimerRef.current === null) {
          logFlushTimerRef.current = window.setTimeout(flushPendingLogs, 120);
        }
      }
    }

    function handleMessage(ev: MessageEvent) {
      const data = ev.data;
      if (!data || data.__openmi !== PREVIEW_BRIDGE_SOURCE) return;
      if (data.type === "navigate") return;

      if (Array.isArray(data.batch)) {
        for (const item of data.batch) {
          if (!item || typeof item !== "object") continue;
          processEntry({
            id: crypto.randomUUID(),
            level: item.level === "error" || item.level === "warn" ? item.level : "log",
            message: String(item.message || ""),
            stack: item.stack ? String(item.stack) : undefined,
            source: item.source ? String(item.source) : undefined,
            timestamp: new Date().toISOString(),
          });
        }
        return;
      }

      processEntry({
        id: crypto.randomUUID(),
        level: data.level === "error" || data.level === "warn" ? data.level : "log",
        message: String(data.message || ""),
        stack: data.stack ? String(data.stack) : undefined,
        source: data.source ? String(data.source) : undefined,
        timestamp: new Date().toISOString(),
      });
    }

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [autoHealEnabled, isGenerating, runGeneration]);

  // Create a genuinely empty project (files: {}) — zero placeholder content
  async function createEmptyProject(title = "Untitled Project"): Promise<BuilderProject | null> {
    if (!session?.user) return null;
    setMessages([]);
    pendingLogsRef.current = [];
    setLogs([]);
    setVersions([]);
    setPublishedSite(null);
    setCheckpointsOpen(false);
    setStageTab("preview");

    let { data: created, error: createErr } = await supabase
      .from("builder_projects")
      .insert({
        user_id: session.user.id,
        title,
        description: "",
        files: {},
        messages: [],
        active_version_number: 0,
        template_id: null,
      })
      .select("*")
      .single();

    if (createErr && /messages/i.test(createErr.message)) {
      const retry = await supabase
        .from("builder_projects")
        .insert({
          user_id: session.user.id,
          title,
          description: "",
          files: {},
          active_version_number: 0,
          template_id: null,
        })
        .select("*")
        .single();
      created = retry.data;
      createErr = retry.error;
    }

    if (createErr) {
      console.warn("[openmi-builder] Failed to create project in Supabase, falling back to local:", createErr.message);
    }

    const project = (created as BuilderProject) || createLocalEmptyProject(session.user.id, title);
    hydratedProjectIdRef.current = project.id;
    const ownerId = session.user.id;
    setProjects((prev) => {
      const next = [project, ...prev];
      writeLocalProjects(ownerId, next);
      return next;
    });
    setActiveProjectId(project.id);
    setView("workspace");
    setReloadKey((k) => k + 1);
    return project;
  }

  // Start a new project directly from the Home Launchpad prompt bar
  async function handleStartFromPrompt(promptText: string) {
    const title = deriveProjectTitle(promptText);
    const project = await createEmptyProject(title);
    if (project) {
      pendingPromptRef.current = { projectId: project.id, prompt: promptText };
    }
  }

  // Open an existing project in the split workspace (preserving its saved chat history)
  function handleOpenProject(id: string) {
    const target = projects.find((p) => p.id === id) ?? null;
    hydratedProjectIdRef.current = id;
    setActiveProjectId(id);
    setMessages(loadProjectMessages(target));
    pendingLogsRef.current = [];
    setLogs([]);
    setCheckpointsOpen(false);
    setStageTab("preview");
    setView("workspace");
    setReloadKey((k) => k + 1);
  }

  // Create new project from opt-in starter template
  async function handleSelectTemplate(tpl: StarterTemplate) {
    if (!session?.user) return;
    setTemplatesOpen(false);
    setMessages([]);
    pendingLogsRef.current = [];
    setLogs([]);
    setCheckpointsOpen(false);
    setStageTab("preview");

    let { data: created, error: createErr } = await supabase
      .from("builder_projects")
      .insert({
        user_id: session.user.id,
        title: tpl.name,
        description: tpl.description,
        files: tpl.files,
        messages: [],
        active_version_number: 1,
        template_id: tpl.id,
      })
      .select("*")
      .single();

    if (createErr && /messages/i.test(createErr.message)) {
      const retry = await supabase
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
      created = retry.data;
      createErr = retry.error;
    }

    if (createErr) {
      console.warn("[openmi-builder] Failed to create template project in Supabase, falling back to local:", createErr.message);
    }

    const project = (created as BuilderProject) || createLocalTemplateProject(session.user.id, tpl);
    hydratedProjectIdRef.current = project.id;
    const ownerId = session.user.id;
    setProjects((prev) => {
      const next = [project, ...prev];
      writeLocalProjects(ownerId, next);
      return next;
    });
    setActiveProjectId(project.id);
    setPublishedSite(null);
    setView("workspace");
    setReloadKey((k) => k + 1);
  }

  // Apply SQL migration against user's own Supabase project via Composio
  async function handleApplySql(messageId: string, proposal: SqlProposal) {
    if (!session || !activeProject) return;
    const projectId = activeProject.id;

    const patchProposalInMessages = (
      list: ChatMessage[],
      patch: Partial<SqlProposal>,
    ): ChatMessage[] =>
      list.map((m) =>
        m.id === messageId
          ? {
              ...m,
              sqlProposals: m.sqlProposals?.map((p) =>
                p.id === proposal.id ? { ...p, ...patch } : p,
              ),
            }
          : m,
      );

    const applyLocalUpdate = (patch: Partial<SqlProposal>, persist: boolean) => {
      const currentProj = projectsRef.current.find((p) => p.id === projectId) ?? null;
      const base =
        activeProjectIdRef.current === projectId
          ? messages
          : loadProjectMessages(currentProj);
      const next = patchProposalInMessages(base, patch);
      if (activeProjectIdRef.current === projectId) {
        setMessages((prev) => patchProposalInMessages(prev, patch));
      }
      if (persist) {
        persistProjectMessages(projectId, next);
      }
    };

    applyLocalUpdate({ status: "applying", errorMessage: undefined }, false);

    try {
      const res = await executeSqlMigration(session.access_token, projectId, proposal.sql);
      applyLocalUpdate({ status: "applied", warnings: res.warnings }, true);
      if (activeProjectIdRef.current === projectId) {
        setBackend((prev) => (prev ? { ...prev, schema_snapshot: res.schema_snapshot } : prev));
      }
      setBannerToast(
        `SQL migration applied${res.mock_mode ? " (Sandbox)" : ""}: ${res.tables_created.join(", ") || "success"}`,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "SQL execution failed.";
      applyLocalUpdate({ status: "failed", errorMessage: errMsg }, true);
    }
  }

  async function handleRenameProject(id: string, nextTitle: string) {
    const clean = nextTitle.trim().slice(0, 80);
    if (!clean) return;
    const now = new Date().toISOString();
    setProjects((prev) => {
      const updated = prev.map((p) =>
        p.id === id ? { ...p, title: clean, updated_at: now } : p,
      );
      if (userIdRef.current) {
        writeLocalProjects(userIdRef.current, updated);
      }
      return updated;
    });
    const { error } = await supabase
      .from("builder_projects")
      .update({ title: clean, updated_at: now })
      .eq("id", id);
    if (error) {
      setBannerToast(`Renamed locally, but cloud sync failed: ${error.message}`);
    }
  }

  async function handleDeleteProject(id: string) {
    const prevTimer = saveTimersRef.current.get(id);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      saveTimersRef.current.delete(id);
    }
    setProjects((prev) => {
      const updated = prev.filter((p) => p.id !== id);
      if (userIdRef.current) {
        writeLocalProjects(userIdRef.current, updated);
      }
      return updated;
    });
    setPublishedProjectIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    if (activeProjectIdRef.current === id) {
      setActiveProjectId("");
      setView("home");
    }
    const { error } = await supabase.from("builder_projects").delete().eq("id", id);
    if (error) {
      setBannerToast(`Removed locally, but cloud delete failed: ${error.message}`);
    } else {
      setBannerToast("Project deleted.");
    }
  }

  async function handleSignOut() {
    abortRef.current?.abort();
    for (const timer of saveTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    saveTimersRef.current.clear();
    hydratedProjectIdRef.current = "";
    clearBuilderLocalCache();
    setProjects([]);
    setPublishedProjectIds(new Set());
    setActiveProjectId("");
    setMessages([]);
    setVersions([]);
    setPublishedSite(null);
    setBackend(null);
    setCredits(null);
    setHomeFilter("home");
    setView("home");
    setSidebarDrawerOpen(false);
    await supabase.auth.signOut();
  }

  const authTopBar = (
    <header className="auth-topbar">
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <a href="/" className="auth-back-link">
          <ArrowLeft size={15} />
          <span>Home</span>
        </a>
        <a href="/" className="auth-brand" aria-label="Openmi Home">
          <span className="auth-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 100 100" fill="currentColor">
              <path fillRule="evenodd" d="M54.3 11.2A37.5 38.8 0 1 0 54.3 88.8A37.5 38.8 0 1 0 54.3 11.2ZM54.3 23.4A21.7 26.6 0 1 1 54.3 76.6A21.7 26.6 0 1 1 54.3 23.4Z" />
              <rect x="8" y="36.2" width="78" height="13.8" />
            </svg>
          </span>
          <span className="auth-brand-title">Openmi</span>
        </a>
      </div>
      <nav style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 13.5, fontWeight: 500 }}>
        <a href="/download" style={{ color: "inherit", textDecoration: "none" }}>Download</a>
        <a href="/docs" style={{ color: "inherit", textDecoration: "none" }}>Docs</a>
        <a href="/try" style={{ color: "inherit", textDecoration: "none" }}>Try</a>
        <a href="/pay" style={{ color: "inherit", textDecoration: "none" }}>Passes</a>
      </nav>
    </header>
  );

  if (!authReady) {
    return (
      <div className="auth-gate">
        {authTopBar}
        <div className="auth-gate-body">
          <div className="auth-card" style={{ maxWidth: 420, width: "100%", display: "flex", flexDirection: "column", gap: 12 }}>
            <span className="builder-skeleton" style={{ width: "55%", height: 22, borderRadius: 8 }} />
            <span className="builder-skeleton" style={{ width: "100%", height: 14, borderRadius: 6 }} />
            <span className="builder-skeleton" style={{ width: "80%", height: 14, borderRadius: 6 }} />
          </div>
        </div>
      </div>
    );
  }

  if (!session) {
    const starterExamples = [
      {
        title: "SaaS Waitlist & Pricing",
        desc: "Modern landing page with interactive pricing toggle, feature grid, and waitlist form.",
        prompt: "Build a clean SaaS landing page with a hero, interactive monthly/annual pricing toggle, and email waitlist form."
      },
      {
        title: "Personal Expense Tracker",
        desc: "Local-first budget dashboard with category filters, charts, and CSV export.",
        prompt: "Build a responsive personal expense tracker with category filters, monthly totals, and CSV export."
      },
      {
        title: "Developer Portfolio & Docs",
        desc: "Minimal portfolio with project cards, live search, and dark/light theme toggle.",
        prompt: "Build a minimalist developer portfolio with filterable project cards, blog posts, and a dark/light toggle."
      }
    ];

    const goToLoginWithPrompt = (promptText: string) => {
      const target = promptText.trim()
        ? `/build?prompt=${encodeURIComponent(promptText.trim())}`
        : window.location.pathname + window.location.search;
      window.location.href = `/login?next=${encodeURIComponent(target)}`;
    };

    return (
      <div className="auth-gate">
        {authTopBar}
        <div className="auth-gate-body" style={{ padding: "32px 20px" }}>
          <div className="auth-card" style={{ maxWidth: 760, width: "100%", textAlign: "left" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
              <Sparkles size={24} style={{ color: "var(--pink)" }} />
              <h1 style={{ fontFamily: '"Newsreader", Georgia, serif', fontSize: 30, fontWeight: 600, letterSpacing: "-0.02em", margin: 0, color: "var(--ink)" }}>
                Openmi Web Builder
              </h1>
            </div>
            <p style={{ margin: "0 0 18px", fontSize: 14, color: "var(--muted)", lineHeight: 1.55 }}>
              Describe an app to generate live React/HTML code and publish to <code>&lt;slug&gt;.openmi.space</code>. Explore templates below — sign in only when you click Generate &amp; Deploy.
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const formData = new FormData(e.currentTarget);
                goToLoginWithPrompt(String(formData.get("guestPrompt") || ""));
              }}
              style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 22 }}
            >
              <textarea
                id="guest-builder-prompt"
                name="guestPrompt"
                rows={3}
                placeholder="Describe the web app you want to build..."
                style={{
                  width: "100%",
                  padding: "12px 14px",
                  borderRadius: 12,
                  border: "1px solid var(--border-strong)",
                  background: "var(--surface-2)",
                  color: "var(--ink)",
                  fontFamily: "inherit",
                  fontSize: 14,
                  resize: "vertical",
                  boxSizing: "border-box"
                }}
              />
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <button type="submit" className="btn btn-primary">
                  <LogIn size={15} />
                  Generate &amp; Deploy (Sign in)
                </button>
                <a href="/try" className="btn btn-secondary">
                  Or try GitHub Repo Chat &rarr;
                </a>
              </div>
            </form>

            <div style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--muted)", marginBottom: 10 }}>
              Example &amp; Remix Previews
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
              {starterExamples.map((ex) => (
                <button
                  key={ex.title}
                  type="button"
                  onClick={() => {
                    const el = document.getElementById("guest-builder-prompt") as HTMLTextAreaElement | null;
                    if (el) {
                      el.value = ex.prompt;
                      el.focus();
                    }
                  }}
                  style={{
                    textAlign: "left",
                    padding: 14,
                    borderRadius: 12,
                    border: "1px solid var(--border-strong)",
                    background: "var(--surface-2)",
                    color: "var(--ink)",
                    cursor: "pointer",
                    fontFamily: "inherit"
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--ink)", marginBottom: 4 }}>{ex.title}</div>
                  <div style={{ fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.45 }}>{ex.desc}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const userEmail = session.user.email ?? "";
  const fileCount = activeProject ? Object.keys(activeProject.files || {}).length : 0;

  return (
    <div className="builder-shell">
      {bannerToast && (
        <div className="toast-banner">
          <span>{bannerToast}</span>
          <button
            type="button"
            className="toast-close"
            onClick={() => setBannerToast("")}
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
      )}

      {view === "home" || !activeProject ? (
        <HomeView
          userEmail={userEmail}
          projects={projects}
          projectsLoading={projectsLoading}
          publishedProjectIds={publishedProjectIds}
          filter={homeFilter}
          onFilterChange={setHomeFilter}
          credits={credits}
          theme={theme}
          onThemeChange={setTheme}
          onSubmitPrompt={(p) => handleStartFromPrompt(p)}
          onOpenProject={handleOpenProject}
          onCreateEmptyProject={() => {
            createEmptyProject();
          }}
          onRenameProject={handleRenameProject}
          onDeleteProject={handleDeleteProject}
          onOpenTemplates={() => setTemplatesOpen(true)}
          onSignOut={handleSignOut}
        />
      ) : (
        <>
          <TopBar
            projects={projects}
            activeProject={activeProject}
            onSelectProject={handleOpenProject}
            onGoHome={() => {
              setHomeFilter("home");
              setView("home");
            }}
            onToggleSidebar={() => setSidebarDrawerOpen(true)}
            stageTab={stageTab}
            onStageTabChange={(tab) => {
              setStageTab(tab);
              setMobilePane("stage");
            }}
            fileCount={fileCount}
            checkpointsOpen={checkpointsOpen}
            onToggleCheckpoints={() => {
              setCheckpointsOpen((v) => !v);
              setMobilePane("chat");
            }}
            versionsCount={versions.length}
            onOpenPublish={() => setPublishOpen(true)}
            theme={theme}
            onThemeChange={setTheme}
            credits={credits}
            publishedSite={publishedSite}
            backend={backend}
          />

          <div className="mobile-pane-bar" role="tablist" aria-label="Mobile view switcher">
            <button
              type="button"
              className={mobilePane === "chat" ? "active" : ""}
              onClick={() => setMobilePane("chat")}
            >
              <MessageSquare size={13} />
              Chat
            </button>
            <button
              type="button"
              className={mobilePane === "stage" && stageTab === "preview" ? "active" : ""}
              onClick={() => {
                setStageTab("preview");
                setMobilePane("stage");
              }}
            >
              <Eye size={13} />
              Preview
            </button>
            <button
              type="button"
              className={mobilePane === "stage" && stageTab === "code" ? "active" : ""}
              onClick={() => {
                setStageTab("code");
                setMobilePane("stage");
              }}
            >
              <Code2 size={13} />
              Code
            </button>
            <button
              type="button"
              className={mobilePane === "stage" && stageTab === "database" ? "active" : ""}
              onClick={() => {
                setStageTab("database");
                setMobilePane("stage");
              }}
            >
              <Database size={13} />
              DB
            </button>
          </div>

          <div className="workspace-split">
            <ChatPanel
              className={mobilePane === "stage" ? "hide-mobile" : ""}
              widthPx={chatWidth}
              messages={messages}
              versions={versions}
              activeVersionNumber={activeProject.active_version_number}
              remixedFromSlug={activeProject.remixed_from_slug}
              isGenerating={isGenerating}
              statusText={statusText}
              autoHealEnabled={autoHealEnabled}
              onToggleAutoHeal={setAutoHealEnabled}
              backend={backend}
              showCheckpoints={checkpointsOpen}
              onCloseCheckpoints={() => setCheckpointsOpen(false)}
              onOpenFileInCode={(path) => {
                setSelectedCodeFile(path);
                setStageTab("code");
                setMobilePane("stage");
              }}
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

            <div
              className={`split-resizer ${isDraggingSplit ? "dragging" : ""}`}
              onMouseDown={() => setIsDraggingSplit(true)}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize chat and preview panels"
            />

            <section className={`stage-pane ${mobilePane === "chat" ? "hide-mobile" : ""}`}>
              {stageTab === "preview" && (
                <PreviewPane
                  files={activeProject.files}
                  reloadKey={reloadKey}
                  viewport={viewport}
                  onViewportChange={setViewport}
                  onReload={() => {
                    pendingLogsRef.current = [];
                    setLogs([]);
                    setReloadKey((k) => k + 1);
                  }}
                  logs={logs}
                  onClearLogs={() => {
                    pendingLogsRef.current = [];
                    setLogs([]);
                  }}
                  onManualAutoFix={(err) =>
                    runGeneration("", {
                      message: err.message,
                      stack: err.stack,
                      source: err.source,
                    })
                  }
                  onOpenTemplates={() => setTemplatesOpen(true)}
                  publishedSite={publishedSite}
                  isGenerating={isGenerating}
                  statusText={statusText}
                />
              )}

              {stageTab === "code" && (
                <CodeWorkspace
                  files={activeProject.files}
                  projectTitle={activeProject.title}
                  selectedFile={selectedCodeFile}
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
                    const next = { ...activeProject.files };
                    delete next[path];
                    persistProjectFiles(activeProject.id, next);
                  }}
                />
              )}

              {stageTab === "database" && (
                <DatabaseDrawer
                  open
                  inline
                  accessToken={session.access_token}
                  projectId={activeProject.id}
                  projectTitle={activeProject.title}
                  projectDescription={activeProject.description}
                  projectFiles={activeProject.files}
                  onBackendChanged={(b) => {
                    setBackend(b);
                    const targetPid = activeProject.id;
                    const nextFullstack = Boolean(b);
                    setProjects((prev) => {
                      const updated = prev.map((p) =>
                        p.id === targetPid ? { ...p, is_fullstack: nextFullstack } : p,
                      );
                      const ownerId =
                        updated.find((p) => p.id === targetPid)?.user_id || userIdRef.current;
                      if (ownerId) {
                        writeLocalProjects(ownerId, updated);
                      }
                      return updated;
                    });
                  }}
                />
              )}
            </section>
          </div>
        </>
      )}

      {sidebarDrawerOpen && (
        <div className="sidebar-drawer-backdrop" onClick={() => setSidebarDrawerOpen(false)}>
          <ProjectSidebar
            userEmail={userEmail}
            projects={projects}
            activeProjectId={activeProject?.id ?? ""}
            activeFilter={homeFilter}
            onSelectFilter={(f) => {
              setHomeFilter(f);
              setView("home");
            }}
            publishedProjectIds={publishedProjectIds}
            onOpenProject={handleOpenProject}
            onCreateEmptyProject={() => {
              createEmptyProject();
            }}
            onOpenTemplates={() => setTemplatesOpen(true)}
            onGoHome={() => {
              setHomeFilter("home");
              setView("home");
            }}
            onSignOut={handleSignOut}
            theme={theme}
            onThemeChange={setTheme}
            credits={credits}
            drawerMode
            onCloseDrawer={() => setSidebarDrawerOpen(false)}
          />
        </div>
      )}

      <TemplateModal
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onSelect={handleSelectTemplate}
      />

      {activeProject && (
        <PublishModal
          open={publishOpen}
          onClose={() => setPublishOpen(false)}
          accessToken={session.access_token}
          project={activeProject}
          publishedSite={publishedSite}
          theme={theme}
          onPublished={(s) => {
            setPublishedSite(s);
            setPublishedProjectIds((prev) => {
              const next = new Set(prev);
              if (s?.is_published) next.add(activeProject.id);
              else next.delete(activeProject.id);
              return next;
            });
          }}
        />
      )}
      <Analytics />
    </div>
  );
}
