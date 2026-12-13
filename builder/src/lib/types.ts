export type ThemeMode = "light" | "dusk" | "dark" | "oled";

export type ViewportMode = "desktop" | "tablet" | "mobile";

export type ProjectFiles = Record<string, string>;

export interface BuilderProject {
  id: string;
  user_id: string;
  title: string;
  description: string;
  files: ProjectFiles;
  messages?: ChatMessage[];
  active_version_number: number;
  template_id?: string | null;
  remixed_from_slug?: string | null;
  is_fullstack: boolean;
  created_at: string;
  updated_at: string;
}

export interface BuilderVersion {
  id: string;
  project_id: string;
  version_number: number;
  prompt: string;
  summary: string;
  files: ProjectFiles;
  created_at: string;
}

export interface PublishedSite {
  id: string;
  project_id: string;
  slug: string;
  title: string;
  is_published: boolean;
  is_flagged?: boolean;
  remix_enabled: boolean;
  remix_count: number;
  views_count: number;
  published_at: string;
  updated_at?: string;
}

export interface SqlProposal {
  id: string;
  title: string;
  sql: string;
  status: "pending" | "applying" | "applied" | "failed" | "blocked";
  errorMessage?: string;
  warnings?: string[];
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: string;
  isAutoFix?: boolean;
  filesUpdated?: string[];
  sqlProposals?: SqlProposal[];
}

export interface PreviewLogEntry {
  id: string;
  level: "error" | "warn" | "log";
  message: string;
  stack?: string;
  source?: string;
  timestamp: string;
}

export interface CreditsStatus {
  tier: "free" | "quota" | "paid" | "ultra";
  is_paid: boolean;
  is_ultra: boolean;
  paid_until?: string | null;
  ultra_until?: string | null;
  quota_remaining: number;
  quota_percent: number;
}

export interface SupabaseProjectOption {
  ref: string;
  name: string;
  region?: string;
  status?: string;
  supabase_url: string;
  anon_key?: string;
}

export interface ProjectBackendBinding {
  project_id: string;
  connection_id?: string | null;
  supabase_project_ref: string;
  supabase_project_name: string;
  supabase_url: string;
  supabase_anon_key: string;
  schema_snapshot: Array<{ table: string; rls_enabled?: boolean }>;
  is_mock: boolean;
  updated_at?: string;
}

export interface ComposioStatusResponse {
  tier: "free" | "paid" | "ultra";
  is_paid: boolean;
  mock_mode: boolean;
  connection: {
    id: string;
    status: "pending" | "connected" | "disconnected" | "error";
    is_mock: boolean;
    selected_project_ref?: string | null;
    selected_project_name?: string | null;
    selected_project_url?: string | null;
    connected_at?: string | null;
  } | null;
  project_backend: ProjectBackendBinding | null;
  migrations: Array<{
    id: string;
    sql_text: string;
    warnings: string[];
    status: string;
    error_message?: string | null;
    is_mock: boolean;
    executed_at: string;
  }>;
}
