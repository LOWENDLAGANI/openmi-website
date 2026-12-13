import { useEffect, useState } from "react";
import {
  AppWindow,
  ArrowUp,
  Database,
  FolderOpen,
  Globe,
  LayoutGrid,
  Menu,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type { BuilderProject, CreditsStatus, ThemeMode } from "../lib/types";
import { ProjectSidebar } from "./ProjectSidebar";

interface HomeViewProps {
  userEmail: string;
  projects: BuilderProject[];
  projectsLoading?: boolean;
  publishedProjectIds: Set<string>;
  filter: "home" | "all" | "published";
  onFilterChange: (f: "home" | "all" | "published") => void;
  credits: CreditsStatus | null;
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
  onSubmitPrompt: (prompt: string, projectType: string | null) => void;
  onOpenProject: (id: string) => void;
  onCreateEmptyProject: () => void;
  onRenameProject: (id: string, nextTitle: string) => void;
  onDeleteProject: (id: string) => void;
  onOpenTemplates: () => void;
  onSignOut: () => void;
}

const PROJECT_TYPES = [
  { id: "Website", label: "Website", icon: Globe },
  { id: "Web App", label: "Web App", icon: AppWindow },
  { id: "Tool", label: "Tool", icon: Wrench },
  { id: "Full-Stack", label: "Full-Stack", icon: Database },
] as const;

function formatLastUpdated(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Updated recently";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function HomeView({
  userEmail,
  projects,
  projectsLoading = false,
  publishedProjectIds,
  filter,
  onFilterChange,
  credits,
  theme,
  onThemeChange,
  onSubmitPrompt,
  onOpenProject,
  onCreateEmptyProject,
  onRenameProject,
  onDeleteProject,
  onOpenTemplates,
  onSignOut,
}: HomeViewProps) {
  const [prompt, setPrompt] = useState("");
  const [selectedType, setSelectedType] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  useEffect(() => {
    if (!openMenuId) return;
    function onDocClick() {
      setOpenMenuId(null);
    }
    window.addEventListener("click", onDocClick);
    return () => window.removeEventListener("click", onDocClick);
  }, [openMenuId]);

  const filteredProjects =
    filter === "published"
      ? projects.filter((p) => publishedProjectIds.has(p.id))
      : filter === "home"
        ? projects.slice(0, 6)
        : projects;

  const sectionTitle =
    filter === "all"
      ? "All Projects"
      : filter === "published"
        ? "Published Sites"
        : "Your Projects";

  function handleSend() {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    const prefix = selectedType ? `[${selectedType}] ` : "";
    setPrompt("");
    onSubmitPrompt(`${prefix}${trimmed}`, selectedType);
  }

  function startRename(p: BuilderProject) {
    setOpenMenuId(null);
    setRenamingId(p.id);
    setRenameDraft(p.title);
  }

  function commitRename(id: string) {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (trimmed) {
      onRenameProject(id, trimmed);
    }
  }

  const tierLabel = credits
    ? credits.tier === "quota"
      ? "QUOTA"
      : credits.is_paid
        ? `${credits.tier.toUpperCase()} Pass`
        : "Upgrade"
    : null;

  return (
    <div className="home-layout">
      <ProjectSidebar
        userEmail={userEmail}
        projects={projects}
        activeProjectId=""
        activeFilter={filter}
        onSelectFilter={onFilterChange}
        publishedProjectIds={publishedProjectIds}
        onOpenProject={onOpenProject}
        onCreateEmptyProject={onCreateEmptyProject}
        onOpenTemplates={onOpenTemplates}
        onGoHome={() => onFilterChange("home")}
        onSignOut={onSignOut}
        theme={theme}
        onThemeChange={onThemeChange}
        credits={credits}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
      />

      {mobileMenuOpen && (
        <div className="sidebar-drawer-backdrop" onClick={() => setMobileMenuOpen(false)}>
          <ProjectSidebar
            userEmail={userEmail}
            projects={projects}
            activeProjectId=""
            activeFilter={filter}
            onSelectFilter={onFilterChange}
            publishedProjectIds={publishedProjectIds}
            onOpenProject={onOpenProject}
            onCreateEmptyProject={onCreateEmptyProject}
            onOpenTemplates={onOpenTemplates}
            onGoHome={() => onFilterChange("home")}
            onSignOut={onSignOut}
            theme={theme}
            onThemeChange={onThemeChange}
            credits={credits}
            drawerMode
            onCloseDrawer={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      <main className="home-main">
        <header className="home-topbar">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setMobileMenuOpen(true)}
              title="Open menu"
              style={{ display: "inline-flex" }}
            >
              <Menu size={18} />
            </button>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--muted)" }}>
              Openmi Builder
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button type="button" className="btn btn-sm btn-ghost" onClick={onCreateEmptyProject}>
              <Plus size={14} />
              New Empty Project
            </button>
            {tierLabel ? (
              <a href="/pay" className="btn btn-sm btn-pink">
                {tierLabel}
              </a>
            ) : (
              <span className="builder-skeleton" style={{ width: 76, height: 28, borderRadius: 8 }} />
            )}
          </div>
        </header>

        {filter === "home" && (
          <section className="home-hero">
            <h1>What will you build today?</h1>
            <p className="home-hero-sub">
              Create live apps &amp; websites by chatting with AI, then publish straight to{" "}
              <code style={{ fontFamily: "JetBrains Mono, monospace", fontSize: 13 }}>
                *.openmi.space
              </code>
              .
            </p>

            <div className="hero-composer">
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder="Describe what you want to build..."
                autoFocus
              />

              <div className="hero-composer-foot">
                <div className="hero-composer-left">
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={onOpenTemplates}
                    title="Start from a starter template"
                  >
                    <LayoutGrid size={14} />
                    Templates
                  </button>

                  {selectedType && (
                    <span className="type-chip-active">
                      {selectedType}
                      <button
                        type="button"
                        onClick={() => setSelectedType(null)}
                        aria-label={`Remove ${selectedType}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  className="send-circle"
                  onClick={handleSend}
                  disabled={!prompt.trim()}
                  title="Start building"
                  aria-label="Start building"
                >
                  <ArrowUp size={17} />
                </button>
              </div>
            </div>

            <div className="home-type-row">
              {PROJECT_TYPES.map((t) => {
                const Icon = t.icon;
                const active = selectedType === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`home-type-card ${active ? "active" : ""}`}
                    onClick={() => setSelectedType(active ? null : t.id)}
                  >
                    <Icon size={18} />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="home-alt-row">
              <span>or start with</span>
              <button type="button" className="btn btn-sm" onClick={onCreateEmptyProject}>
                New Empty Project
              </button>
              <button type="button" className="btn btn-sm" onClick={onOpenTemplates}>
                Starter Template
              </button>
            </div>
          </section>
        )}

        <section
          className="home-projects-wrap"
          style={filter !== "home" ? { marginTop: 28 } : undefined}
        >
          <div className="home-projects-head">
            <h2>{sectionTitle}</h2>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {projectsLoading ? (
                <span className="builder-skeleton" style={{ width: 68, height: 14, borderRadius: 6 }} />
              ) : (
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  {filteredProjects.length} {filteredProjects.length === 1 ? "project" : "projects"}
                </span>
              )}
              {!projectsLoading && filter === "home" && projects.length > 6 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => onFilterChange("all")}
                >
                  View all
                </button>
              )}
              {filter !== "home" && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onFilterChange("home")}
                >
                  New Prompt
                </button>
              )}
            </div>
          </div>

          {projectsLoading ? (
            <div className="projects-grid" aria-busy="true" aria-label="Loading projects">
              {[0, 1, 2].map((i) => (
                <div key={i} className="project-card" style={{ pointerEvents: "none", gap: 12 }}>
                  <span className="builder-skeleton" style={{ width: "65%", height: 16, borderRadius: 6 }} />
                  <div className="project-card-meta">
                    <span className="builder-skeleton" style={{ width: 56, height: 12, borderRadius: 6 }} />
                    <span className="builder-skeleton" style={{ width: 92, height: 12, borderRadius: 6 }} />
                  </div>
                </div>
              ))}
            </div>
          ) : filteredProjects.length === 0 ? (
            <div
              className="empty-state"
              style={{
                border: "1px dashed var(--border-strong)",
                borderRadius: 16,
                background: "var(--surface)",
              }}
            >
              <div className="empty-state-icon">
                {filter === "published" ? <Globe size={20} /> : <FolderOpen size={20} />}
              </div>
              <h3>{filter === "published" ? "No published sites yet" : "No projects yet"}</h3>
              <p>
                {filter === "published"
                  ? "Open any project and click Publish to launch it at *.openmi.space."
                  : "Your workspace is empty. Enter a prompt above to generate your first app, or click New Empty Project."}
              </p>
            </div>
          ) : (
            <div className="projects-grid">
              {filteredProjects.map((p) => {
                const fileCount = Object.keys(p.files || {}).length;
                const isLive = publishedProjectIds.has(p.id);
                const isRenaming = renamingId === p.id;
                const isMenuOpen = openMenuId === p.id;
                return (
                  <div
                    key={p.id}
                    className="project-card"
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (!isRenaming) onOpenProject(p.id);
                    }}
                    onKeyDown={(e) => {
                      if (!isRenaming && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        onOpenProject(p.id);
                      }
                    }}
                    style={{ position: "relative" }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      {isRenaming ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            commitRename(p.id);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          style={{ flex: 1, minWidth: 0 }}
                        >
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onBlur={() => commitRename(p.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                setRenamingId(null);
                              }
                            }}
                            autoFocus
                            maxLength={80}
                            aria-label="Rename project"
                            style={{
                              width: "100%",
                              padding: "4px 8px",
                              borderRadius: 6,
                              border: "1px solid var(--pink)",
                              background: "var(--bg)",
                              color: "var(--ink)",
                              fontSize: 13.5,
                              fontWeight: 600,
                            }}
                          />
                        </form>
                      ) : (
                        <div className="project-card-title">{p.title}</div>
                      )}

                      <div
                        style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {isLive && (
                          <span className="pill-badge live" style={{ padding: "2px 7px", fontSize: 10 }}>
                            Live
                          </span>
                        )}
                        {p.is_fullstack && (
                          <span className="pill-badge paid" style={{ padding: "2px 7px", fontSize: 10 }}>
                            Full-Stack
                          </span>
                        )}
                        <div style={{ position: "relative" }}>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Project actions for ${p.title}`}
                            aria-haspopup="menu"
                            aria-expanded={isMenuOpen}
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenMenuId(isMenuOpen ? null : p.id);
                            }}
                            style={{ width: 26, height: 26 }}
                          >
                            <MoreHorizontal size={15} />
                          </button>
                          {isMenuOpen && (
                            <div
                              role="menu"
                              className="project-card-menu"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                role="menuitem"
                                className="project-card-menu-item"
                                onClick={() => startRename(p)}
                              >
                                <Pencil size={13} />
                                <span>Rename</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="project-card-menu-item is-danger"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  if (window.confirm(`Delete "${p.title}"? This cannot be undone.`)) {
                                    onDeleteProject(p.id);
                                  }
                                }}
                              >
                                <Trash2 size={13} />
                                <span>Delete</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="project-card-meta">
                      <span>
                        {fileCount === 0
                          ? "Empty"
                          : `${fileCount} ${fileCount === 1 ? "file" : "files"}`}
                      </span>
                      <span title={new Date(p.updated_at).toLocaleString()}>
                        Updated {formatLastUpdated(p.updated_at)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
