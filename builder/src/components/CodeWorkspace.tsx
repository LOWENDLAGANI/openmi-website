import { useState } from "react";
import { Download, FileCode2, Plus, Trash2 } from "lucide-react";
import { buildPreviewHtml } from "../lib/previewBridge";
import type { ProjectFiles } from "../lib/types";

interface CodeWorkspaceProps {
  files: ProjectFiles;
  projectTitle: string;
  onChangeFile: (path: string, content: string) => void;
  onAddFile: (path: string) => void;
  onDeleteFile: (path: string) => void;
}

export function CodeWorkspace({
  files,
  projectTitle,
  onChangeFile,
  onAddFile,
  onDeleteFile,
}: CodeWorkspaceProps) {
  const paths = Object.keys(files).sort((a, b) => {
    if (a === "index.html") return -1;
    if (b === "index.html") return 1;
    return a.localeCompare(b);
  });

  const [selectedPath, setSelectedPath] = useState<string>(paths[0] ?? "index.html");
  const [newFileName, setNewFileName] = useState("");
  const [adding, setAdding] = useState(false);

  const activePath = files[selectedPath] !== undefined ? selectedPath : paths[0] ?? "index.html";

  function handleAdd() {
    const clean = newFileName.trim().replace(/^\/+/, "").replace(/\.\./g, "");
    if (!clean) return;
    onAddFile(clean);
    setSelectedPath(clean);
    setNewFileName("");
    setAdding(false);
  }

  function handleExportHtml() {
    const bundled = buildPreviewHtml(files, false);
    const blob = new Blob([bundled], { type: "text/html; charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${projectTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "openmi-app"}.html`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="code-split">
      <div className="file-tree">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "2px 4px 8px" }}>
          <span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--muted)" }}>
            Files
          </span>
          <div style={{ display: "flex", gap: 4 }}>
            <button
              type="button"
              className="btn btn-sm"
              style={{ padding: "3px 6px" }}
              onClick={() => setAdding((v) => !v)}
              title="New file"
            >
              <Plus size={12} />
            </button>
            <button
              type="button"
              className="btn btn-sm"
              style={{ padding: "3px 6px" }}
              onClick={handleExportHtml}
              title="Download single-file HTML"
            >
              <Download size={12} />
            </button>
          </div>
        </div>

        {adding && (
          <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
            <input
              className="field-input"
              style={{ padding: "5px 7px", fontSize: 12 }}
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleAdd();
              }}
              placeholder="utils.js"
              autoFocus
            />
            <button type="button" className="btn btn-sm btn-primary" onClick={handleAdd}>
              Add
            </button>
          </div>
        )}

        {paths.map((path) => (
          <div key={path} style={{ display: "flex", alignItems: "center", gap: 2 }}>
            <button
              type="button"
              className={`file-item ${activePath === path ? "active" : ""}`}
              onClick={() => setSelectedPath(path)}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, overflow: "hidden", textOverflow: "ellipsis" }}>
                <FileCode2 size={13} />
                {path}
              </span>
            </button>
            {path !== "index.html" && (
              <button
                type="button"
                onClick={() => onDeleteFile(path)}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--muted)",
                  cursor: "pointer",
                  padding: 4,
                }}
                title={`Delete ${path}`}
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        ))}
      </div>

      <textarea
        className="code-textarea"
        spellCheck={false}
        value={files[activePath] ?? ""}
        onChange={(e) => onChangeFile(activePath, e.target.value)}
      />
    </div>
  );
}
