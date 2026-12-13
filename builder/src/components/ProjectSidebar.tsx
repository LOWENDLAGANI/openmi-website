import {
  ArrowLeft,
  FolderKanban,
  Globe,
  Home,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Receipt,
  Settings,
  Sparkles,
} from "lucide-react";
import type { BuilderProject, CreditsStatus, ThemeMode } from "../lib/types";

interface ProjectSidebarProps {
  userEmail: string;
  projects: BuilderProject[];
  activeProjectId: string;
  activeFilter: "home" | "all" | "published";
  onSelectFilter: (f: "home" | "all" | "published") => void;
  publishedProjectIds?: Set<string>;
  onOpenProject: (id: string) => void;
  onCreateEmptyProject: () => void;
  onOpenTemplates: () => void;
  onGoHome: () => void;
  onSignOut?: () => void;
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
  credits: CreditsStatus | null;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  drawerMode?: boolean;
  onCloseDrawer?: () => void;
}

const THEMES: Array<{ id: ThemeMode; label: string }> = [
  { id: "dark", label: "Dark" },
  { id: "oled", label: "OLED" },
  { id: "dusk", label: "Dusk" },
  { id: "light", label: "Light" },
];

export function ProjectSidebar({
  userEmail,
  projects,
  activeProjectId,
  activeFilter,
  onSelectFilter,
  publishedProjectIds,
  onOpenProject,
  onCreateEmptyProject,
  onOpenTemplates,
  onGoHome,
  onSignOut,
  theme,
  onThemeChange,
  credits,
  collapsed = false,
  onToggleCollapse,
  drawerMode = false,
  onCloseDrawer,
}: ProjectSidebarProps) {
  const displayName = userEmail.split("@")[0] || "Workspace";
  const publishedCount = projects.filter((p) => publishedProjectIds?.has(p.id)).length;

  return (
    <aside
      className={`sidebar ${collapsed && !drawerMode ? "collapsed" : ""} ${drawerMode ? "drawer-mode" : ""}`}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="sidebar-top">
        {(!collapsed || drawerMode) && (
          <button
            type="button"
            className="sidebar-brand"
            onClick={() => {
              onSelectFilter("home");
              onGoHome();
              onCloseDrawer?.();
            }}
          >
            <svg width="20" height="20" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                d="M54.3 11.2A37.5 38.8 0 1 0 54.3 88.8A37.5 38.8 0 1 0 54.3 11.2ZM54.3 23.4A21.7 26.6 0 1 1 54.3 76.6A21.7 26.6 0 1 1 54.3 23.4Z"
              />
              <rect x="8" y="36.2" width="78" height="13.8" />
            </svg>
            <span>
              Openmi<span className="sidebar-brand-dot">.</span>
            </span>
          </button>
        )}

        {onToggleCollapse && !drawerMode && (
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleCollapse}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        )}
      </div>

      {(!collapsed || drawerMode) && (
        <div className="sidebar-account">
          <span className="sidebar-account-email" title={userEmail}>
            {displayName}
          </span>
          {credits ? (
            <a
              href="/pay"
              className={`pill-badge ${credits.is_paid ? "paid" : ""}`}
              style={{ padding: "2px 7px", fontSize: 10.5 }}
            >
              {credits.tier.toUpperCase()}
            </a>
          ) : (
            <span className="builder-skeleton" style={{ width: 42, height: 18, borderRadius: 999 }} />
          )}
        </div>
      )}

      <nav className="sidebar-nav" aria-label="Builder navigation">
        <button
          type="button"
          className={`sidebar-item ${activeFilter === "home" ? "active" : ""}`}
          onClick={() => {
            onSelectFilter("home");
            onGoHome();
            onCloseDrawer?.();
          }}
          title="Home"
        >
          <Home size={15} />
          {(!collapsed || drawerMode) && <span>Home</span>}
        </button>

        <button
          type="button"
          className="sidebar-item"
          onClick={() => {
            onCreateEmptyProject();
            onCloseDrawer?.();
          }}
          title="New Empty Project"
        >
          <Plus size={15} />
          {(!collapsed || drawerMode) && <span>New Empty Project</span>}
        </button>

        <button
          type="button"
          className="sidebar-item"
          onClick={() => {
            onOpenTemplates();
            onCloseDrawer?.();
          }}
          title="Templates"
        >
          <LayoutGrid size={15} />
          {(!collapsed || drawerMode) && <span>Templates</span>}
        </button>

        {(!collapsed || drawerMode) && (
          <>
            <div className="sidebar-section-label">Projects</div>

            <button
              type="button"
              className={`sidebar-item ${activeFilter === "all" ? "active" : ""}`}
              onClick={() => {
                onSelectFilter("all");
                onCloseDrawer?.();
              }}
            >
              <FolderKanban size={15} />
              <span>All projects</span>
              <span className="sidebar-item-count">{projects.length}</span>
            </button>

            <button
              type="button"
              className={`sidebar-item ${activeFilter === "published" ? "active" : ""}`}
              onClick={() => {
                onSelectFilter("published");
                onCloseDrawer?.();
              }}
            >
              <Globe size={15} />
              <span>Published</span>
              <span className="sidebar-item-count">{publishedCount}</span>
            </button>

            {projects.length === 0 ? (
              <div style={{ padding: "8px 10px", fontSize: 12, color: "var(--muted)" }}>
                No projects yet.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 4 }}>
                {projects.slice(0, 10).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`sidebar-item ${activeProjectId === p.id ? "active" : ""}`}
                    onClick={() => {
                      onOpenProject(p.id);
                      onCloseDrawer?.();
                    }}
                    title={p.title}
                  >
                    <Globe size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {p.title}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="sidebar-section-label" style={{ marginTop: 10 }}>Openmi Account</div>

            <a href="/dashboard" className="sidebar-item">
              <LayoutDashboard size={14} />
              <span>Dashboard</span>
            </a>
            <a href="/provider" className="sidebar-item">
              <KeyRound size={14} />
              <span>Providers (BYOK)</span>
            </a>
            <a href="/receipt" className="sidebar-item">
              <Receipt size={14} />
              <span>Receipts</span>
            </a>
            <a href="/settings" className="sidebar-item">
              <Settings size={14} />
              <span>Settings</span>
            </a>
          </>
        )}
      </nav>

      {(!collapsed || drawerMode) && (
        <div className="sidebar-footer">
          {credits && (
            <a
              href="/pay"
              className="sidebar-item"
              style={{ fontSize: 12, justifyContent: "space-between" }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Sparkles size={13} style={{ color: "var(--pink)" }} />
                Quota left
              </span>
              <strong style={{ color: "var(--ink)" }}>{credits.quota_percent}%</strong>
            </a>
          )}

          <div className="theme-seg" role="radiogroup" aria-label="Theme mode">
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                className={theme === t.id ? "active" : ""}
                onClick={() => onThemeChange(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <a href="/" className="sidebar-item" style={{ fontSize: 12 }}>
            <ArrowLeft size={13} />
            <span>Back to Openmi</span>
          </a>

          {onSignOut && (
            <button
              type="button"
              className="sidebar-item"
              style={{ fontSize: 12, color: "var(--muted)" }}
              onClick={() => {
                onCloseDrawer?.();
                onSignOut();
              }}
            >
              <LogOut size={13} />
              <span>Sign out</span>
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
