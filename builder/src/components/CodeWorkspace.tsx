import { useEffect, useState } from "react";
import { Download, FileCode2, FolderOpen, Plus, Trash2 } from "lucide-react";
import { buildPreviewHtml } from "../lib/previewBridge";
import type { ProjectFiles } from "../lib/types";

interface CodeWorkspaceProps {
  files: ProjectFiles;
  projectTitle: string;
  selectedFile?: string | null;
  onChangeFile: (path: string, content: string) => void;
  onAddFile: (path: string) => void;
  onDeleteFile: (path: string) => void;
}

export function CodeWorkspace({
  files,
  projectTitle,
  selectedFile,
  onChangeFile,
  onAddFile,
  onDeleteFile,
}: CodeWorkspaceProps) {
  const paths = Object.keys(files).sort((a, b) => {
    if (a === "index.html") return -1;
    if (b === "index.html") return 1;
    return a.localeCompare(b);
  });

  const [selectedPath, setSelectedPath] = useState<string>(paths[0] ?? "");
  const [newFileName, setNewFileName] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (selectedFile && files[selectedFile] !== undefined) {
      setSelectedPath(selectedFile);
    }
  }, [selectedFile, files]);

  const activePath =
    selectedPath && files[selectedPath] !== undefined ? selectedPath : (paths[0] ?? "");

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
    if (!bundled) return;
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
            Files ({paths.length})
          </span>
          <div style={{ display: "flex", gap: 4 }}>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={() => setAdding((v) => !v)}
              title="New file"
            >
              <Plus size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={handleExportHtml}
              disabled={paths.length === 0 || !files["index.html"]}
              title="Download single-file HTML"
            >
              <Download size={13} />
            </button>
          </div>
        </div>

        {adding && (
          <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
            <input
              className="field-input"
              style={{ padding: "5px 7px", fontSize: 12 }}
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleAdd();
              }}
              placeholder="index.html"
              autoFocus
            />
            <button type="button" className="btn btn-sm btn-primary" onClick={handleAdd}>
              Add
            </button>
          </div>
        )}

        {paths.length === 0 ? (
          <div style={{ padding: "12px 6px", fontSize: 12, color: "var(--muted)" }}>
            No files yet.
          </div>
        ) : (
          paths.map((path) => (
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
            </div>
          ))
        )}
      </div>

      {paths.length === 0 || !activePath ? (
        <div className="empty-state" style={{ background: "var(--code-bg)" }}>
          <div className="empty-state-icon">
            <FolderOpen size={20} />
          </div>
          <h3>Code workspace is empty</h3>
          <p>
            No files exist in this project yet. Generate files from the chat on the left, or click{" "}
            <strong>+</strong> to create a file manually.
          </p>
        </div>
      ) : (
        <div className="code-editor-col">
          <div className="code-editor-head">
            <span>{activePath}</span>
            <span style={{ fontSize: 11, color: "var(--muted)" }}>
              {(files[activePath] ?? "").split("\n").length} lines
            </span>
          </div>
          <textarea
            className="code-textarea"
            spellCheck={false}
            value={files[activePath] ?? ""}
            onChange={(e) => onChangeFile(activePath, e.target.value)}
          />
        </div>
      )}
    </div>
  );
}
