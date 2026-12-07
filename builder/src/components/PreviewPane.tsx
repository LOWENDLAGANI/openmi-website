import { useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import { buildPreviewHtml } from "../lib/previewBridge";
import type { PreviewLogEntry, ProjectFiles, ViewportMode } from "../lib/types";

interface PreviewPaneProps {
  files: ProjectFiles;
  reloadKey: number;
  viewport: ViewportMode;
  onViewportChange: (v: ViewportMode) => void;
  onReload: () => void;
  logs: PreviewLogEntry[];
  onClearLogs: () => void;
  onManualAutoFix: (err: PreviewLogEntry) => void;
  isGenerating: boolean;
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
  isGenerating,
}: PreviewPaneProps) {
  const [consoleOpen, setConsoleOpen] = useState(false);

  const srcDoc = useMemo(() => buildPreviewHtml(files, true), [files]);
  const errorLogs = logs.filter((l) => l.level === "error");
  const latestError = errorLogs[errorLogs.length - 1] ?? null;

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div className="preview-frame-wrap">
        <iframe
          key={reloadKey}
          title="Openmi Live Preview"
          className={`preview-iframe ${viewport}`}
          sandbox="allow-scripts allow-forms allow-modals allow-popups"
          srcDoc={srcDoc}
        />
      </div>

      <div className="console-bar">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setConsoleOpen((v) => !v)}
          >
            <Terminal size={13} />
            Console ({logs.length})
            {consoleOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </button>

          {latestError && (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                color: "var(--danger)",
                fontWeight: 600,
                maxWidth: 360,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={latestError.message}
            >
              <AlertCircle size={14} />
              {latestError.message}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {latestError && (
            <button
              type="button"
              className="btn btn-sm btn-pink"
              disabled={isGenerating}
              onClick={() => onManualAutoFix(latestError)}
            >
              <Wrench size={13} />
              Auto-Fix Error
            </button>
          )}

          <div className="theme-seg">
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

          <button type="button" className="btn btn-sm" onClick={onReload} title="Reload preview">
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      {consoleOpen && (
        <div className="console-drawer">
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
            <span style={{ color: "#9898a6" }}>Runtime Output &amp; Error Bridge</span>
            <button
              type="button"
              onClick={onClearLogs}
              style={{
                background: "transparent",
                border: "none",
                color: "#9898a6",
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
            <div style={{ color: "#6e6e77" }}>No console output yet.</div>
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
