import { useState } from "react";
import {
  AppWindow,
  ArrowUp,
  Database,
  FolderOpen,
  Globe,
  LayoutGrid,
  Menu,
  Plus,
  Wrench,
  X,
} from "lucide-react";
import type { BuilderProject, CreditsStatus, ThemeMode } from "../lib/types";
import { ProjectSidebar } from "./ProjectSidebar";

interface HomeViewProps {
  userEmail: string;
  projects: BuilderProject[];
  credits: CreditsStatus | null;
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
  onSubmitPrompt: (prompt: string, projectType: string | null) => void;
  onOpenProject: (id: string) => void;
  onCreateEmptyProject: () => void;
  onOpenTemplates: () => void;
}

const PROJECT_TYPES = [
  { id: "Website", label: "Website", icon: Globe },
  { id: "Web App", label: "Web App", icon: AppWindow },
  { id: "Tool", label: "Tool", icon: Wrench },
  { id: "Full-Stack", label: "Full-Stack", icon: Database },
] as const;

export function HomeView({
  userEmail,
  projects,
  credits,
  theme,
  onThemeChange,
  onSubmitPrompt,
  onOpenProject,
  onCreateEmptyProject,
  onOpenTemplates,
}: HomeViewProps) {
  const [prompt, setPrompt] = useState("");
  const [selectedType, setSelectedType] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [filter, setFilter] = useState<"home" | "all" | "published">("home");

  function handleSend() {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    const prefix = selectedType ? `[${selectedType}] ` : "";
    setPrompt("");
    onSubmitPrompt(`${prefix}${trimmed}`, selectedType);
  }

  return (
    <div className="home-layout">
      <ProjectSidebar
        userEmail={userEmail}
        projects={projects}
        activeProjectId=""
        activeFilter={filter}
        onSelectFilter={setFilter}
        onOpenProject={onOpenProject}
        onCreateEmptyProject={onCreateEmptyProject}
        onOpenTemplates={onOpenTemplates}
        onGoHome={() => setFilter("home")}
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
            onSelectFilter={setFilter}
            onOpenProject={onOpenProject}
            onCreateEmptyProject={onCreateEmptyProject}
            onOpenTemplates={onOpenTemplates}
            onGoHome={() => setFilter("home")}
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
              Empty Workspace
            </button>
            <a href="/pay" className="btn btn-sm btn-pink">
              {credits?.is_paid ? `${credits.tier.toUpperCase()} Pass` : "Upgrade"}
            </a>
          </div>
        </header>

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
              Empty Project
            </button>
            <button type="button" className="btn btn-sm" onClick={onOpenTemplates}>
              Starter Template
            </button>
          </div>
        </section>

        <section className="home-projects-wrap">
          <div className="home-projects-head">
            <h2>{filter === "all" ? "All Projects" : "Your Projects"}</h2>
            <span style={{ fontSize: 12, color: "var(--muted)" }}>
              {projects.length} {projects.length === 1 ? "project" : "projects"}
            </span>
          </div>

          {projects.length === 0 ? (
            <div
              className="empty-state"
              style={{
                border: "1px dashed var(--border-strong)",
                borderRadius: 16,
                background: "var(--surface)",
              }}
            >
              <div className="empty-state-icon">
                <FolderOpen size={20} />
              </div>
              <h3>No projects yet</h3>
              <p>
                Your workspace is empty. Enter a prompt above to generate your first app, or open an empty project.
              </p>
            </div>
          ) : (
            <div className="projects-grid">
              {projects.map((p) => {
                const fileCount = Object.keys(p.files || {}).length;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className="project-card"
                    onClick={() => onOpenProject(p.id)}
                  >
                    <div className="project-card-title">{p.title}</div>
                    <div className="project-card-meta">
                      <span>
                        {fileCount === 0
                          ? "Empty"
                          : `${fileCount} ${fileCount === 1 ? "file" : "files"}`}
                      </span>
                      <span>{new Date(p.updated_at).toLocaleDateString()}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
