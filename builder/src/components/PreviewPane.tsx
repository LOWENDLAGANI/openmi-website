import { useMemo, useState } from "react";
import {
  AlertCircle,
  ExternalLink,
  EyeOff,
  LayoutGrid,
  Loader2,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import { buildPreviewHtml } from "../lib/previewBridge";
import type { PreviewLogEntry, ProjectFiles, PublishedSite, ViewportMode } from "../lib/types";

interface PreviewPaneProps {
  files: ProjectFiles;
  reloadKey: number;
  viewport: ViewportMode;
  onViewportChange: (v: ViewportMode) => void;
  onReload: () => void;
  logs: PreviewLogEntry[];
  onClearLogs: () => void;
  onManualAutoFix: (err: PreviewLogEntry) => void;
  onOpenTemplates: () => void;
  publishedSite: PublishedSite | null;
  isGenerating: boolean;
  statusText: string;
}

export function PreviewPane({
  files,
  reloadKey,
  viewport,
  onViewportChange,
  onReload,
  logs,
  onClearLogs,
  onManualAutoFix,
  onOpenTemplates,
  publishedSite,
  isGenerating,
  statusText,
}: PreviewPaneProps) {
  const [consoleOpen, setConsoleOpen] = useState(false);

  const hasContent = Boolean(files["index.html"] && files["index.html"].trim().length > 0);
  const srcDoc = useMemo(() => (hasContent ? buildPreviewHtml(files, true) : ""), [files, hasContent]);
  const errorLogs = logs.filter((l) => l.level === "error");
  const latestError = errorLogs[errorLogs.length - 1] ?? null;

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div className="preview-chrome">
        <div className="theme-seg" role="group" aria-label="Viewport size">
          <button
            type="button"
            className={viewport === "desktop" ? "active" : ""}
            onClick={() => onViewportChange("desktop")}
            title="Desktop viewport"
          >
            <Monitor size={13} />
          </button>
          <button
            type="button"
            className={viewport === "tablet" ? "active" : ""}
            onClick={() => onViewportChange("tablet")}
            title="Tablet viewport"
          >
            <Tablet size={13} />
          </button>
          <button
            type="button"
            className={viewport === "mobile" ? "active" : ""}
            onClick={() => onViewportChange("mobile")}
            title="Mobile viewport"
          >
            <Smartphone size={13} />
          </button>
        </div>

        <div className="preview-url-pill">
          <span className="preview-url-text">
            {publishedSite?.is_published
              ? `https://${publishedSite.slug}.openmi.space`
              : hasContent
                ? "preview · draft"
                : "empty"}
          </span>
          {publishedSite?.is_published && (
            <a
              href={`https://${publishedSite.slug}.openmi.space`}
              target="_blank"
              rel="noopener noreferrer"
              title="Open published site"
              style={{ color: "inherit", display: "inline-flex" }}
            >
              <ExternalLink size={12} />
            </a>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {latestError && (
            <button
              type="button"
              className="btn btn-sm btn-pink"
              disabled={isGenerating}
              onClick={() => onManualAutoFix(latestError)}
              title={latestError.message}
            >
              <Wrench size={12} />
              Auto-Fix
            </button>
          )}

          <button
            type="button"
            className={`btn btn-sm ${errorLogs.length > 0 ? "" : "btn-ghost"}`}
            onClick={() => setConsoleOpen((v) => !v)}
            title="Toggle console"
            style={errorLogs.length > 0 ? { color: "var(--danger)", borderColor: "var(--danger)" } : undefined}
          >
            {errorLogs.length > 0 ? <AlertCircle size={13} /> : <Terminal size={13} />}
            <span className="hide-mobile">Console</span> ({logs.length})
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onReload}
            disabled={!hasContent}
            title="Reload preview"
            aria-label="Reload preview"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      <div className={`preview-frame-wrap ${viewport !== "desktop" && hasContent ? "framed" : ""}`}>
        {!hasContent ? (
          <div className="empty-state">
            {isGenerating ? (
              <>
                <div className="empty-state-icon accent">
                  <Loader2 size={20} className="spin" />
                </div>
                <h3>Building your app…</h3>
                <p>{statusText || "Generating files from your prompt."}</p>
              </>
            ) : (
              <>
                <div className="empty-state-icon">
                  <EyeOff size={20} />
                </div>
                <h3>Preview is empty</h3>
                <p>
                  No files have been generated yet. Send a prompt in the chat on the left to build your app.
                </p>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ marginTop: 6 }}
                  onClick={onOpenTemplates}
                >
                  <LayoutGrid size={13} />
                  Or start from a template
                </button>
              </>
            )}
          </div>
        ) : (
          <iframe
            key={reloadKey}
            title="Openmi Live Preview"
            className={`preview-iframe ${viewport}`}
            sandbox="allow-scripts allow-forms allow-modals allow-popups"
            srcDoc={srcDoc}
          />
        )}
      </div>

      {consoleOpen && (
        <div className="console-drawer">
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
            <span style={{ color: "var(--muted)" }}>Runtime Output &amp; Error Bridge</span>
            <button
              type="button"
              onClick={onClearLogs}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--muted)",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 11,
              }}
            >
              <Trash2 size={11} />
              Clear
            </button>
          </div>
          {logs.length === 0 ? (
            <div style={{ color: "var(--muted)" }}>Console is empty.</div>
          ) : (
            logs.map((entry) => (
              <div key={entry.id} className={`console-line ${entry.level}`}>
                [{entry.level.toUpperCase()}] {entry.message}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
