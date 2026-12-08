import {
  Code2,
  Database,
  Eye,
  Globe,
  History,
  Moon,
  PanelLeft,
  Sparkles,
  Sun,
} from "lucide-react";
import type {
  BuilderProject,
  CreditsStatus,
  ProjectBackendBinding,
  PublishedSite,
  ThemeMode,
} from "../lib/types";

declare const __OPENMI_VERSION__: string;

export type StageTab = "preview" | "code" | "database";

interface TopBarProps {
  projects: BuilderProject[];
  activeProject: BuilderProject | null;
  onSelectProject: (id: string) => void;
  onGoHome: () => void;
  onToggleSidebar: () => void;
  stageTab: StageTab;
  onStageTabChange: (tab: StageTab) => void;
  fileCount: number;
  checkpointsOpen: boolean;
  onToggleCheckpoints: () => void;
  versionsCount: number;
  onOpenPublish: () => void;
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
  credits: CreditsStatus | null;
  publishedSite: PublishedSite | null;
  backend: ProjectBackendBinding | null;
}

const THEME_ORDER: ThemeMode[] = ["dark", "oled", "dusk", "light"];

function fmtQuota(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(Math.max(0, Math.floor(n)));
}

export function TopBar({
  projects,
  activeProject,
  onSelectProject,
  onGoHome,
  onToggleSidebar,
  stageTab,
  onStageTabChange,
  fileCount,
  checkpointsOpen,
  onToggleCheckpoints,
  versionsCount,
  onOpenPublish,
  theme,
  onThemeChange,
  credits,
  publishedSite,
  backend,
}: TopBarProps) {
  function cycleTheme() {
    const idx = THEME_ORDER.indexOf(theme);
    const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
    onThemeChange(next);
  }

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="brand-icon-btn"
          onClick={onGoHome}
          title={`Openmi Builder Home (${__OPENMI_VERSION__})`}
          aria-label="Openmi Builder Home"
        >
          <svg width="20" height="20" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">
            <path
              fillRule="evenodd"
              d="M54.3 11.2A37.5 38.8 0 1 0 54.3 88.8A37.5 38.8 0 1 0 54.3 11.2ZM54.3 23.4A21.7 26.6 0 1 1 54.3 76.6A21.7 26.6 0 1 1 54.3 23.4Z"
            />
            <rect x="8" y="36.2" width="78" height="13.8" />
          </svg>
        </button>

        <span
          className="version-pill"
          style={{
            fontFamily: "var(--font-mono, 'JetBrains Mono', monospace)",
            fontSize: "11px",
            fontWeight: 600,
            padding: "2px 7px",
            borderRadius: "999px",
            border: "1px solid var(--border, rgba(255,255,255,0.12))",
            opacity: 0.75,
            userSelect: "none",
          }}
        >
          {__OPENMI_VERSION__}
        </span>

        <button
          type="button"
          className="icon-btn"
          onClick={onToggleSidebar}
          title="Projects sidebar"
          aria-label="Toggle projects sidebar"
        >
          <PanelLeft size={16} />
        </button>

        <select
          className="project-select"
          value={activeProject?.id ?? ""}
          onChange={(e) => onSelectProject(e.target.value)}
          aria-label="Select project"
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>

        <button
          type="button"
          className={`icon-btn ${checkpointsOpen ? "active" : ""}`}
          onClick={onToggleCheckpoints}
          title={`Checkpoints (${versionsCount})`}
          aria-label="Toggle version checkpoints"
        >
          <History size={15} />
        </button>
      </div>

      <div className="topbar-center">
        <div className="stage-seg" role="tablist" aria-label="Workspace view">
          <button
            type="button"
            role="tab"
            aria-selected={stageTab === "preview"}
            className={stageTab === "preview" ? "active" : ""}
            onClick={() => onStageTabChange("preview")}
          >
            <Eye size={14} />
            Preview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={stageTab === "code"}
            className={stageTab === "code" ? "active" : ""}
            onClick={() => onStageTabChange("code")}
          >
            <Code2 size={14} />
            Code{fileCount > 0 ? ` (${fileCount})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={stageTab === "database"}
            className={stageTab === "database" ? "active" : ""}
            onClick={() => onStageTabChange("database")}
            title="Full-Stack Supabase Database"
          >
            <Database size={14} />
            {backend ? backend.supabase_project_name.slice(0, 12) : "Database"}
          </button>
        </div>
      </div>

      <div className="topbar-right">
        {credits && (
          <a
            href="/pay"
            className={`pill-badge hide-mobile ${credits.is_paid ? "paid" : ""}`}
            title="Quota & Passes"
          >
            <Sparkles size={11} />
            {credits.tier.toUpperCase()} · {fmtQuota(credits.quota_remaining)}
          </a>
        )}

        <button
          type="button"
          className="icon-btn"
          onClick={cycleTheme}
          title={`Theme: ${theme.toUpperCase()} (click to switch)`}
          aria-label="Switch theme"
        >
          {theme === "light" ? <Sun size={15} /> : <Moon size={15} />}
        </button>

        <button type="button" className="btn btn-sm btn-pink" onClick={onOpenPublish}>
          <Globe size={13} />
          {publishedSite?.is_published ? "Published" : "Publish"}
        </button>
      </div>
    </header>
  );
}
