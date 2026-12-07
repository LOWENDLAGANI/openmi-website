import {
  Database,
  Globe,
  LayoutGrid,
  Sparkles,
} from "lucide-react";
import type {
  BuilderProject,
  CreditsStatus,
  ProjectBackendBinding,
  PublishedSite,
  ThemeMode,
} from "../lib/types";

interface TopBarProps {
  projects: BuilderProject[];
  activeProject: BuilderProject | null;
  onSelectProject: (id: string) => void;
  onOpenTemplates: () => void;
  onOpenPublish: () => void;
  onOpenDatabase: () => void;
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
  credits: CreditsStatus | null;
  publishedSite: PublishedSite | null;
  backend: ProjectBackendBinding | null;
}

const THEMES: Array<{ id: ThemeMode; label: string }> = [
  { id: "light", label: "Light" },
  { id: "dusk", label: "Dusk" },
  { id: "dark", label: "Dark" },
  { id: "oled", label: "OLED" },
];

function fmtQuota(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(Math.max(0, Math.floor(n)));
}

export function TopBar({
  projects,
  activeProject,
  onSelectProject,
  onOpenTemplates,
  onOpenPublish,
  onOpenDatabase,
  theme,
  onThemeChange,
  credits,
  publishedSite,
  backend,
}: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar-left">
        <a href="/" className="brand-chip" title="Back to Openmi">
          <svg width="20" height="20" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">
            <path
              fillRule="evenodd"
              d="M54.3 11.2A37.5 38.8 0 1 0 54.3 88.8A37.5 38.8 0 1 0 54.3 11.2ZM54.3 23.4A21.7 26.6 0 1 1 54.3 76.6A21.7 26.6 0 1 1 54.3 23.4Z"
            />
            <rect x="8" y="36.2" width="78" height="13.8" />
          </svg>
          <span>Openmi</span>
        </a>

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

        <button type="button" className="btn btn-sm" onClick={onOpenTemplates}>
          <LayoutGrid size={14} />
          Templates
        </button>
      </div>

      <div className="topbar-center">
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
      </div>

      <div className="topbar-right">
        {credits && (
          <a href="/pay" className={`pill-badge ${credits.is_paid ? "paid" : ""}`} title="Quota & Passes">
            <Sparkles size={11} />
            {credits.tier.toUpperCase()} · {fmtQuota(credits.quota_remaining)}
          </a>
        )}

        <button
          type="button"
          className={`btn btn-sm ${backend ? "btn-lime" : ""}`}
          onClick={onOpenDatabase}
          title="Full-Stack Supabase via Composio OAuth"
        >
          <Database size={14} />
          {backend ? `DB: ${backend.supabase_project_name.slice(0, 14)}` : "Database"}
        </button>

        <button type="button" className="btn btn-sm btn-pink" onClick={onOpenPublish}>
          <Globe size={14} />
          {publishedSite?.is_published ? `${publishedSite.slug}.openmi.space` : "Publish"}
        </button>
      </div>
    </header>
  );
}
