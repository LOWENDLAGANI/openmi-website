import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Code2, Database, Eye, LogIn, MessageSquare, Sparkles } from "lucide-react";
import { supabase } from "./lib/supabase";
import {
  executeSqlMigration,
  fetchComposioStatus,
  fetchCreditsStatus,
  remixPublishedSite,
  streamBuilderChat,
} from "./lib/builderApi";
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
const LOCAL_PROJECTS_KEY = "openmi_builder_local_projects_v1";
const LOCAL_MESSAGES_PREFIX = "openmi_builder_msgs_v1_";
const MAX_SAVED_MESSAGES = 100;
const MAX_AUTO_HEAL_ATTEMPTS = 2;

function loadProjectMessages(project: BuilderProject | null): ChatMessage[] {
  if (!project) return [];
  if (Array.isArray(project.messages) && project.messages.length > 0) {
    return project.messages;
  }
  try {
    const raw = localStorage.getItem(`${LOCAL_MESSAGES_PREFIX}${project.id}`);
    const parsed = raw ? (JSON.parse(raw) as ChatMessage[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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
    .replace(/<<<FILE\s+path="[^"]+">>>[\s\S]*?(?:<<<END_FILE>>>|$)/g, "")
    .replace(/<<<SQL_MIGRATION\s+title="[^"]+">>>[\s\S]*?(?:<<<END_SQL_MIGRATION>>>|$)/g, "")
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
  const [projects, setProjects] = useState<BuilderProject[]>([]);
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
  const saveTimerRef = useRef<number | null>(null);
  const pendingPromptRef = useRef<{ projectId: string; prompt: string } | null>(null);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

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

  // Load projects, credits, and handle ?remix=<slug> / ?supabase=connected
  useEffect(() => {
    if (!session?.user) return;
    let cancelled = false;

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

      const { data: dbProjects, error: dbErr } = await supabase
        .from("builder_projects")
        .select("*")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false })
        .limit(30);

      if (cancelled) return;

      if (!dbErr && Array.isArray(dbProjects)) {
        const list = dbProjects as BuilderProject[];
        const dbIds = new Set(list.map((p) => p.id));

        // Migrate any local-only projects created while DB was unavailable
        try {
          const raw = localStorage.getItem(LOCAL_PROJECTS_KEY);
          const localList = raw ? (JSON.parse(raw) as BuilderProject[]) : [];
          const unsynced = localList.filter(
            (p) => p && p.user_id === userId && !dbIds.has(p.id),
          );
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
        } catch {
          // ignore localStorage parse/sync issues
        }

        if (cancelled) return;
        setProjects(list);
        if (remixedProjectId) {
          setActiveProjectId(remixedProjectId);
          setView("workspace");
        } else if (supabaseParam === "connected" && list.length > 0) {
          setActiveProjectId(list[0].id);
          setView("workspace");
        }
        return;
      }

      // Local fallback when DB migrations aren't pushed yet (still honest: stays empty if none saved)
      try {
        const raw = localStorage.getItem(LOCAL_PROJECTS_KEY);
        const parsed = raw ? (JSON.parse(raw) as BuilderProject[]) : [];
        setProjects(parsed);
        if (supabaseParam === "connected" && parsed.length > 0) {
          setActiveProjectId(parsed[0].id);
          setView("workspace");
        }
      } catch {
        setProjects([]);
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

  // Persist chat history per project to Supabase (builder_projects.messages) + localStorage
  const persistProjectMessages = useCallback(
    (projectId: string, nextMessages: ChatMessage[]) => {
      const trimmed = nextMessages.slice(-MAX_SAVED_MESSAGES);
      try {
        localStorage.setItem(`${LOCAL_MESSAGES_PREFIX}${projectId}`, JSON.stringify(trimmed));
      } catch {
        // ignore
      }
      setProjects((prev) => {
        const updated = prev.map((p) =>
          p.id === projectId ? { ...p, messages: trimmed } : p,
        );
        try {
          localStorage.setItem(LOCAL_PROJECTS_KEY, JSON.stringify(updated));
        } catch {
          // ignore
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
  const hydratedProjectIdRef = useRef<string>("");
  useEffect(() => {
    if (!activeProject?.id) return;
    if (hydratedProjectIdRef.current === activeProject.id) return;
    hydratedProjectIdRef.current = activeProject.id;
    setMessages(loadProjectMessages(activeProject));
  }, [activeProject]);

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

  // Persist chat history once a generation finishes (or stops)
  const wasGeneratingRef = useRef(false);
  useEffect(() => {
    if (wasGeneratingRef.current && !isGenerating && activeProject?.id) {
      persistProjectMessages(activeProject.id, messages);
    }
    wasGeneratingRef.current = isGenerating;
  }, [isGenerating, activeProject?.id, messages, persistProjectMessages]);

  // Trigger queued initial prompt right after creating a project from HomeView
  useEffect(() => {
    const pending = pendingPromptRef.current;
    if (!pending || !activeProject || activeProject.id !== pending.projectId || isGenerating) {
      return;
    }
    pendingPromptRef.current = null;
    runGeneration(pending.prompt, null);
  }, [activeProject, isGenerating, runGeneration]);

  // Listen for runtime errors from the sandboxed preview iframe -> trigger self-healing loop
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

  // Create a genuinely empty project (files: {}) — zero placeholder content
  async function createEmptyProject(title = "Untitled Project"): Promise<BuilderProject | null> {
    if (!session?.user) return null;
    setMessages([]);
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
    setProjects((prev) => {
      const next = [project, ...prev];
      try {
        localStorage.setItem(LOCAL_PROJECTS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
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
    setProjects((prev) => {
      const next = [project, ...prev];
      try {
        localStorage.setItem(LOCAL_PROJECTS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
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
      const res = await executeSqlMigration(session.access_token, projectId, proposal.sql);
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                sqlProposals: m.sqlProposals?.map((p) =>
                  p.id === proposal.id ? { ...p, status: "applied" as const, warnings: res.warnings } : p,
                ),
              }
            : m,
        );
        persistProjectMessages(projectId, next);
        return next;
      });
      setBackend((prev) => (prev ? { ...prev, schema_snapshot: res.schema_snapshot } : prev));
      setBannerToast(
        `SQL migration applied${res.mock_mode ? " (Sandbox)" : ""}: ${res.tables_created.join(", ") || "success"}`,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "SQL execution failed.";
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                sqlProposals: m.sqlProposals?.map((p) =>
                  p.id === proposal.id ? { ...p, status: "failed" as const, errorMessage: errMsg } : p,
                ),
              }
            : m,
        );
        persistProjectMessages(projectId, next);
        return next;
      });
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
          <Sparkles size={32} style={{ color: "var(--pink)", marginBottom: 12 }} />
          <h1 style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em", margin: "0 0 10px" }}>
            Openmi Builder
          </h1>
          <p style={{ margin: "0 0 22px", fontSize: 14, color: "var(--muted)", lineHeight: 1.55 }}>
            Sign in with your Openmi account to generate live apps with your 1M free starter quota, publish to{" "}
            <code>&lt;slug&gt;.openmi.space</code>, or remix community apps.
          </p>
          <a href={`/login?next=${nextUrl}`} className="btn btn-primary" style={{ width: "100%" }}>
            <LogIn size={15} />
            Sign in to Build
          </a>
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
          credits={credits}
          theme={theme}
          onThemeChange={setTheme}
          onSubmitPrompt={(p) => handleStartFromPrompt(p)}
          onOpenProject={handleOpenProject}
          onCreateEmptyProject={() => {
            createEmptyProject();
          }}
          onOpenTemplates={() => setTemplatesOpen(true)}
        />
      ) : (
        <>
          <TopBar
            projects={projects}
            activeProject={activeProject}
            onSelectProject={handleOpenProject}
            onGoHome={() => setView("home")}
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
                  onBackendChanged={(b) => setBackend(b)}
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
            activeFilter="all"
            onSelectFilter={() => setView("home")}
            onOpenProject={handleOpenProject}
            onCreateEmptyProject={() => {
              createEmptyProject();
            }}
            onOpenTemplates={() => setTemplatesOpen(true)}
            onGoHome={() => setView("home")}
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
          onPublished={(s) => setPublishedSite(s)}
        />
      )}
    </div>
  );
}
